// What Electron cannot say about a floating window: that a click on it leaves the app in front
// alone. See electron/macPanel.ts for why. Built by scripts/build-macos-screencapturekit-helper.mjs.
//
// Node-API is a stable C ABI, so the few functions used are declared here instead of fetching
// Electron's headers.
#import <AppKit/AppKit.h>

typedef void *napi_env, *napi_value, *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);

// The argument is BrowserWindow.getNativeWindowHandle(): a buffer holding an NSView pointer.
static NSWindow *windowArgument(napi_env env, napi_callback_info info) {
	size_t count = 1, length = 0;
	napi_value argument = NULL;
	void *data = NULL;
	if (napi_get_cb_info(env, info, &count, &argument, NULL, NULL) != 0 || count < 1) return nil;
	if (napi_get_buffer_info(env, argument, &data, &length) != 0 || length != sizeof(void *)) return nil;
	return [(__bridge NSView *)(*(void **)data) window];
}

static napi_value preventActivation(napi_env env, napi_callback_info info) {
	NSWindow *window = windowArgument(env, info);
	// AppKit's own setter for the window server's flag. It has no public name.
	SEL setter = NSSelectorFromString(@"_setPreventsActivation:");
	if ([window respondsToSelector:setter]) {
		((void (*)(id, SEL, BOOL))[window methodForSelector:setter])(window, setter, YES);
	}
	return NULL;
}

static napi_value makeKey(napi_env env, napi_callback_info info) {
	[windowArgument(env, info) makeKeyWindow];
	return NULL;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
	napi_value function = NULL;
	napi_create_function(env, "preventActivation", NSUIntegerMax, preventActivation, NULL, &function);
	napi_set_named_property(env, exports, "preventActivation", function);
	napi_create_function(env, "makeKey", NSUIntegerMax, makeKey, NULL, &function);
	napi_set_named_property(env, exports, "makeKey", function);
	return exports;
}
