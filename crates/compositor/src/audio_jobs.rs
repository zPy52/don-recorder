//! Décodage et étirement de l'audio d'un clip, en parallèle du parcours vidéo.
//!
//! Les trois pipelines faisaient ce travail **dans** le callback `on_clip_end` de
//! `walk_composited_timeline`, donc sur le thread de rendu et entre deux clips. Rien
//! n'appelle `progress()` pendant ce temps : la barre d'export s'arrêtait sur le
//! pourcentage de la dernière frame du clip et y restait pour toute la durée du décodage
//! et de l'étirement. C'est la moitié « reporting » du « figé à ~80 % » — la moitié
//! « coût » a été traitée par le passage à atempo, mais un clip long, un repli WSOLA ou
//! n'importe quelle étape audio future reproduisent le symptôme à l'identique.
//!
//! Y répondre en publiant une progression pendant cette phase aurait demandé de changer le
//! protocole natif → JS (il ne transporte qu'un compteur de frames absolu) et de répartir
//! un total que les deux côtés calculent séparément. Déplacer le travail est plus simple et
//! strictement meilleur : l'audio d'un clip ne dépend que de ce clip, il n'y a donc aucune
//! raison qu'il occupe le thread qui compose les frames du clip suivant. Le parcours vidéo
//! continue de rapporter sa progression sans interruption, et le temps audio disparaît du
//! mur d'export au lieu d'y être seulement mieux affiché — ce que
//! `export-pipeline.md` prétendait déjà.
//!
//! Chaque job ouvre son propre `AVFormatContext` sur le fichier du clip : libavformat
//! n'a pas d'état partagé entre contextes, et le décodeur vidéo du parcours en a un autre
//! sur le même chemin, en lecture seule lui aussi.

use crate::audio::{
    apply_gain_db, conform_owned_clip_pcm, decode_clip_audio_cancellable,
    loudness_gain_db_cancellable, PlanarPcm,
};
use crate::export_control::{ExportCancelled, ExportControl};
use crate::regions::SpeedSegment;
use crate::scene::Scene;
use std::collections::VecDeque;
use std::thread::JoinHandle;

/// Nombre de jobs audio en vol.
///
/// Un thread par clip serait sans plafond : une timeline de deux cents clips décoderait
/// deux cents pistes à la fois, chacune avec son contexte ffmpeg et son PCM complet en
/// mémoire. Quatre suffisent à couvrir le décodage d'un clip par le rendu du suivant, qui
/// est tout ce qu'on cherche ici.
const MAX_INFLIGHT_AUDIO_JOBS: usize = 4;

/// Le corps d'un job : décode la fenêtre gardée du clip, l'étire sur ses spans de vitesse et
/// l'amène au niveau de loudness cible avec le gain mesuré sur le fichier entier
/// (`loudness_gain_db`, celui que la preview applique aussi).
///
/// Rend `None` quand le clip se déclare audio mais n'a pas de flux décodable, ou quand le
/// décodage échoue — dans les deux cas l'export continue et le clip sort muet, comme avant
/// que ce travail passe sur un thread. Les deux messages sont les mêmes qu'alors ; ils
/// sortent seulement d'un autre thread.
pub fn decode_and_stretch_clip_audio(
    clip_index: usize,
    screen_path: &str,
    source_start_sec: f64,
    source_end_sec: f64,
    speed_segments: &[SpeedSegment],
    out_fps: f64,
    control: &ExportControl,
) -> Option<PlanarPcm> {
    if control.check().is_err() {
        return None;
    }
    // One output frame past the cut: the clip's last frame can outlast it by that much.
    let decode_end_sec = source_end_sec
        + speed_segments.last().map_or(0.0, |segment| segment.speed / out_fps);
    match decode_clip_audio_cancellable(screen_path, source_start_sec, decode_end_sec, control) {
        Ok(Some(pcm)) => {
            if control.check().is_err() {
                return None;
            }
            let mut pcm = conform_owned_clip_pcm(pcm, speed_segments, out_fps);
            if control.check().is_err() {
                return None;
            }
            match loudness_gain_db_cancellable(screen_path, control) {
                Ok(gain_db) => {
                    apply_gain_db(&mut pcm, gain_db);
                    Some(pcm)
                }
                Err(_) => None,
            }
        }
        Ok(None) => {
            eprintln!(
                "[pipeline] warning: clip #{clip_index} declared audio but has no decodable stream; keeping silence"
            );
            None
        }
        Err(error) if error.downcast_ref::<ExportCancelled>().is_some() => None,
        Err(error) => {
            eprintln!(
                "[pipeline] warning: audio decode of clip #{clip_index} failed ({error:#}); keeping silence"
            );
            None
        }
    }
}

/// Collecte les résultats de jobs indexés lancés au fil du parcours, en bornant le nombre
/// de threads simultanés.
///
/// L'ordre de restitution est celui des index, pas celui d'achèvement : `into_results` rend
/// un `Vec` de la taille annoncée où chaque case porte le résultat de son clip.
pub struct ClipAudioJobs<T> {
    inflight: VecDeque<(usize, JoinHandle<T>)>,
    results: Vec<Option<T>>,
    control: Option<ExportControl>,
}

impl<T: Send + 'static> ClipAudioJobs<T> {
    pub fn new(clip_count: usize) -> Self {
        Self {
            inflight: VecDeque::new(),
            results: (0..clip_count).map(|_| None).collect(),
            control: None,
        }
    }

    /// Comme [`Self::new`], mais associe un [`ExportControl`] annulé automatiquement si la
    /// collection est détruite avant [`Self::into_results`] (par ex. sur erreur de rendu).
    pub fn with_control(clip_count: usize, control: ExportControl) -> Self {
        Self {
            inflight: VecDeque::new(),
            results: (0..clip_count).map(|_| None).collect(),
            control: Some(control),
        }
    }

    /// Lance `job` pour `clip_index`. Si le plafond est atteint, attend d'abord le plus
    /// ancien job en vol — celui qui a eu le plus de temps pour finir.
    pub fn spawn(&mut self, clip_index: usize, job: impl FnOnce() -> T + Send + 'static) {
        while self.inflight.len() >= MAX_INFLIGHT_AUDIO_JOBS {
            self.collect_oldest();
        }
        self.inflight
            .push_back((clip_index, std::thread::spawn(job)));
    }

    /// Attend tous les jobs restants et rend les résultats rangés par index de clip.
    pub fn into_results(mut self) -> Vec<Option<T>> {
        while !self.inflight.is_empty() {
            self.collect_oldest();
        }
        // `mem::take` et pas un move : le `Drop` ci-dessous interdit de sortir un champ de
        // `self`. Il ne trouvera plus rien à joindre, la file étant vide.
        std::mem::take(&mut self.results)
    }

    fn collect_oldest(&mut self) {
        let Some((clip_index, handle)) = self.inflight.pop_front() else {
            return;
        };
        match handle.join() {
            Ok(value) => {
                if let Some(slot) = self.results.get_mut(clip_index) {
                    *slot = Some(value);
                }
            }
            // Un panic dans un job audio ne doit pas emporter l'export : le clip sort
            // muet, comme il le faisait déjà quand `decode_clip_audio` échouait.
            Err(_) => eprintln!(
                "[pipeline] warning: the audio job of clip #{clip_index} panicked; keeping silence"
            ),
        }
    }
}

/// Un `JoinHandle` droppé **détache** son thread. Entre le premier `spawn` et
/// `into_results` il y a des `?` — le parcours lui-même, le flush de l'encodeur — et sur
/// l'un d'eux la collection partait en fumée en laissant jusqu'à quatre décodages en vol
/// dans un addon natif que l'hôte peut décharger. On joint donc à la destruction : rien ne
/// survit à la portée, chemin d'erreur compris.
///
/// Les jobs audio interrogent `ExportControl` de manière coopérative pendant le démux et la
/// mesure de loudness, ce qui leur permet de s'arrêter rapidement en cas d'annulation avant la
/// jonction ci-dessous.
impl<T> Drop for ClipAudioJobs<T> {
    fn drop(&mut self) {
        if !self.inflight.is_empty() {
            if let Some(ctrl) = &self.control {
                ctrl.cancel();
            }
        }
        for (clip_index, handle) in std::mem::take(&mut self.inflight) {
            if handle.join().is_err() {
                eprintln!(
                    "[pipeline] warning: the audio job of clip #{clip_index} panicked while the export was aborted"
                );
            }
        }
    }
}

/// One stretch of the recording's sound: usually one clip. An added camera or picture splits a
/// clip in several while the recording is heard throughout, so those clips form one run, decoded
/// and stretched in one go. Decoding them one by one would fade the sound out and in, and shift it
/// by up to a frame, at a place where nothing was cut.
#[derive(Debug, Clone)]
pub struct SoundRun {
    path: String,
    has_audio: bool,
    /// Index of the last clip of the run.
    last_clip: usize,
    /// (start, end) heard, in the recording's own time.
    window: Option<(f64, f64)>,
    segments: Vec<SpeedSegment>,
}

/// The sound runs of an export, filled in while the walk goes through its clips.
pub struct SoundRuns {
    runs: Vec<SoundRun>,
    /// Per clip: its run, and what turns its source time into the recording's.
    clips: Vec<(usize, f64)>,
}

impl SoundRuns {
    /// `clips`: the screen file of each exported clip and whether it is heard. The scene says
    /// where a clip is only a change of picture (`SceneClip::sound_continues`).
    pub fn new<'a>(
        clips: impl IntoIterator<Item = (&'a str, bool)>,
        scene: Option<&Scene>,
    ) -> Self {
        let mut runs: Vec<SoundRun> = Vec::new();
        let mut of_clip = Vec::new();
        for (index, (screen, has_audio)) in clips.into_iter().enumerate() {
            let scene_clip = scene.and_then(|scene| scene.clips.get(index));
            let path = scene_clip
                .and_then(|clip| clip.sound_path.clone())
                .unwrap_or_else(|| screen.to_string());
            match runs.last_mut() {
                Some(run)
                    if scene_clip.is_some_and(|clip| clip.sound_continues)
                        && run.path == path
                        && run.has_audio == has_audio =>
                {
                    run.last_clip = index;
                }
                _ => runs.push(SoundRun {
                    path,
                    has_audio,
                    last_clip: index,
                    window: None,
                    segments: Vec::new(),
                }),
            }
            of_clip.push((runs.len() - 1, scene_clip.map_or(0.0, |clip| clip.sound_offset_sec)));
        }
        Self { runs, clips: of_clip }
    }

    pub fn len(&self) -> usize {
        self.runs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.runs.is_empty()
    }

    /// The walk reached `clip_index`. Returns the run to decode once its last clip is known.
    pub fn clip_started(
        &mut self,
        clip_index: usize,
        speed_segments: &[SpeedSegment],
    ) -> Option<(usize, SoundRun)> {
        let &(run_index, offset) = self.clips.get(clip_index)?;
        let run = &mut self.runs[run_index];
        for segment in speed_segments {
            let segment = SpeedSegment {
                start_sec: segment.start_sec + offset,
                end_sec: segment.end_sec + offset,
                ..*segment
            };
            let start = run.window.map_or(segment.start_sec, |(start, _)| start);
            run.window = Some((start, segment.end_sec));
            match run.segments.last_mut() {
                // Same speed on both sides: one stretch, so no seam in the middle of a word.
                Some(last) if last.speed == segment.speed => {
                    last.end_sec = segment.end_sec;
                    last.frame_count += segment.frame_count;
                }
                _ => run.segments.push(segment),
            }
        }
        if run.last_clip != clip_index {
            return None;
        }
        self.take(run_index)
    }

    /// Runs whose last clip the walk skipped (it had no frame left to show).
    pub fn unfinished(&mut self) -> Vec<(usize, SoundRun)> {
        (0..self.runs.len()).filter_map(|index| self.take(index)).collect()
    }

    fn take(&mut self, run_index: usize) -> Option<(usize, SoundRun)> {
        let run = &mut self.runs[run_index];
        if !run.has_audio || run.segments.is_empty() {
            return None;
        }
        let job = run.clone();
        run.segments.clear();
        Some((run_index, job))
    }

    /// Frames and "is it heard" per run, from the frames each clip produced: what
    /// `build_audio_concat_plan` lays the sound out from.
    pub fn plan_input(&self, frames_by_clip: &[u64]) -> (Vec<u64>, Vec<bool>) {
        let mut frames = vec![0; self.runs.len()];
        for (&(run, _), count) in self.clips.iter().zip(frames_by_clip) {
            frames[run] += count;
        }
        (frames, self.runs.iter().map(|run| run.has_audio).collect())
    }
}

impl SoundRun {
    /// Decode the run and fit it to the frames its clips produce.
    pub fn decode(&self, run_index: usize, out_fps: f64, control: &ExportControl) -> Option<PlanarPcm> {
        let (start_sec, end_sec) = self.window?;
        decode_and_stretch_clip_audio(
            run_index,
            &self.path,
            start_sec,
            end_sec,
            &self.segments,
            out_fps,
            control,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn results_are_indexed_by_clip_not_by_completion_order() {
        // Le premier job est le plus lent : si on rangeait par ordre d'achèvement, le PCM
        // du clip 0 atterrirait sur le clip 2 et l'export monterait l'audio dans le
        // désordre sans rien signaler.
        let mut jobs = ClipAudioJobs::new(3);
        jobs.spawn(0, || {
            std::thread::sleep(std::time::Duration::from_millis(60));
            "zero"
        });
        jobs.spawn(1, || "one");
        jobs.spawn(2, || "two");
        assert_eq!(
            jobs.into_results(),
            vec![Some("zero"), Some("one"), Some("two")]
        );
    }

    #[test]
    fn a_clip_without_a_job_keeps_its_empty_slot() {
        // Les clips sans audio ne lancent rien ; leur case doit rester `None` pour que
        // `assemble_concatenated_pcm` y mette du silence.
        let mut jobs = ClipAudioJobs::new(3);
        jobs.spawn(1, || 7u32);
        assert_eq!(jobs.into_results(), vec![None, Some(7), None]);
    }

    #[test]
    fn never_more_than_the_cap_run_at_once() {
        // Sans plafond, une timeline longue ouvrirait un contexte ffmpeg et un PCM complet
        // par clip, tous en même temps.
        let live = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let mut jobs = ClipAudioJobs::new(32);
        for index in 0..32 {
            let live = Arc::clone(&live);
            let peak = Arc::clone(&peak);
            jobs.spawn(index, move || {
                let now = live.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now, Ordering::SeqCst);
                std::thread::sleep(std::time::Duration::from_millis(5));
                live.fetch_sub(1, Ordering::SeqCst);
                index
            });
        }
        let results = jobs.into_results();
        assert_eq!(results.len(), 32);
        assert!(results.iter().enumerate().all(|(i, r)| *r == Some(i)));
        assert!(
            peak.load(Ordering::SeqCst) <= MAX_INFLIGHT_AUDIO_JOBS,
            "jusqu'à {} jobs simultanés pour un plafond de {MAX_INFLIGHT_AUDIO_JOBS}",
            peak.load(Ordering::SeqCst)
        );
    }

    #[test]
    fn dropping_the_collection_joins_its_jobs_instead_of_detaching_them() {
        // Le chemin d'erreur : entre le premier `spawn` et `into_results` il y a des `?`.
        // Sans le `Drop`, jusqu'à quatre décodages continuaient dans le vide après l'abandon
        // de l'export, dans un addon que l'hôte peut décharger.
        let finished = Arc::new(AtomicUsize::new(0));
        {
            let mut jobs = ClipAudioJobs::new(4);
            for index in 0..4 {
                let finished = Arc::clone(&finished);
                jobs.spawn(index, move || {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    finished.fetch_add(1, Ordering::SeqCst);
                });
            }
            // Pas d'`into_results` : on abandonne, comme le ferait un `?`.
        }
        assert_eq!(
            finished.load(Ordering::SeqCst),
            4,
            "des jobs tournaient encore après la destruction de la collection"
        );
    }

    #[test]
    fn a_panicking_job_leaves_its_clip_silent_without_taking_the_export_down() {
        let mut jobs = ClipAudioJobs::new(2);
        jobs.spawn(0, || panic!("décodage impossible"));
        jobs.spawn(1, || 42u32);
        assert_eq!(jobs.into_results(), vec![None, Some(42)]);
    }

    #[test]
    fn cancelled_control_skips_audio_decode_immediately() {
        let control = ExportControl::default();
        control.cancel();
        let pcm = decode_and_stretch_clip_audio(
            0,
            "/nonexistent/cancelled-clip.mp4",
            0.0,
            60.0,
            &[],
            60.0,
            &control,
        );
        assert!(pcm.is_none());
    }

    #[test]
    fn dropping_uncollected_jobs_with_control_cancels_inflight_jobs() {
        let control = ExportControl::default();
        {
            let mut jobs = ClipAudioJobs::with_control(1, control.clone());
            let job_control = control.clone();
            jobs.spawn(0, move || {
                while job_control.check().is_ok() {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            });
            // Drop avant `into_results` : simule un `?` sur erreur d'encodage/rendu.
        }
        assert!(control.check().is_err());
    }

    fn segment(start_sec: f64, end_sec: f64, speed: f64, frame_count: u64) -> SpeedSegment {
        SpeedSegment { start_sec, end_sec, speed, output_start_sec: 0.0, first_frame: 0, frame_count }
    }

    fn scene(clips: &str) -> Scene {
        Scene::from_json(&format!(
            r##"{{"clips":[{clips}],"layout":{{"preset":"no-webcam","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false}},"effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},"background":{{"kind":"color","color":"#000000"}},"zoomRegions":[],"cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},"cropByClip":[],"output":{{"width":1920,"height":1080,"fps":30}}}}"##
        ))
        .unwrap()
    }

    #[test]
    fn a_change_of_picture_keeps_one_run_of_sound() {
        // take [0,2] | added picture at 10 s over take [2,4] | take [4,6], then a real cut to 8.
        let scene = scene(
            r#"{"screenPath":"a","webcamPath":"","sourceStartSec":0,"sourceEndSec":2,"webcamOffsetSec":0,"hasAudio":true},
            {"screenPath":"b","webcamPath":"","sourceStartSec":10,"sourceEndSec":12,"webcamOffsetSec":0,"hasAudio":true,"soundPath":"a","soundOffsetSec":-8,"soundContinues":true},
            {"screenPath":"a","webcamPath":"","sourceStartSec":4,"sourceEndSec":6,"webcamOffsetSec":0,"hasAudio":true,"soundContinues":true},
            {"screenPath":"a","webcamPath":"","sourceStartSec":8,"sourceEndSec":9,"webcamOffsetSec":0,"hasAudio":true}"#,
        );
        let clips = [("a", true), ("b", true), ("a", true), ("a", true)];
        let mut runs = SoundRuns::new(clips, Some(&scene));
        assert_eq!(runs.len(), 2);
        assert!(runs.clip_started(0, &[segment(0.0, 2.0, 1.0, 60)]).is_none());
        assert!(runs.clip_started(1, &[segment(10.0, 11.0, 1.0, 30), segment(11.0, 12.0, 2.0, 15)]).is_none());
        let (index, run) = runs.clip_started(2, &[segment(4.0, 6.0, 2.0, 30)]).unwrap();
        assert_eq!((index, run.path.as_str(), run.window), (0, "a", Some((0.0, 6.0))));
        let spans: Vec<_> =
            run.segments.iter().map(|s| (s.start_sec, s.end_sec, s.speed, s.frame_count)).collect();
        assert_eq!(spans, vec![(0.0, 3.0, 1.0, 90), (3.0, 6.0, 2.0, 45)]);
        let (index, run) = runs.clip_started(3, &[segment(8.0, 9.0, 1.0, 30)]).unwrap();
        assert_eq!((index, run.window), (1, Some((8.0, 9.0))));
        assert!(runs.unfinished().is_empty());
        assert_eq!(runs.plan_input(&[60, 45, 30, 30]), (vec![135, 30], vec![true, true]));
    }

    #[test]
    fn a_run_whose_last_clip_is_skipped_is_still_decoded_and_a_muted_one_never() {
        let scene = scene(
            r#"{"screenPath":"a","webcamPath":"","sourceStartSec":0,"sourceEndSec":2,"webcamOffsetSec":0,"hasAudio":true},
            {"screenPath":"a","webcamPath":"","sourceStartSec":2,"sourceEndSec":2,"webcamOffsetSec":0,"hasAudio":true,"soundContinues":true}"#,
        );
        let mut runs = SoundRuns::new([("a", true), ("a", true)], Some(&scene));
        assert!(runs.clip_started(0, &[segment(0.0, 2.0, 1.0, 60)]).is_none());
        assert_eq!(runs.unfinished().len(), 1);
        let mut muted = SoundRuns::new([("a", false)], None);
        assert!(muted.clip_started(0, &[segment(0.0, 2.0, 1.0, 60)]).is_none());
        assert!(muted.unfinished().is_empty());
    }
}
