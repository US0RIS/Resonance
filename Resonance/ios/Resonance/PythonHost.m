#import "PythonHost.h"
#include <Python/Python.h>

// Follows "Adding Python to an iOS project" in the CPython docs: isolated config, UTF-8 mode,
// unbuffered stdio, no bytecode writing, system logger on, home = <bundle>/python.
static void ResonanceRunPython(NSString *scriptPath, NSString *appPath) {
    PyStatus status;
    PyPreConfig preconfig;
    PyConfig config;
    wchar_t *w;

    PyPreConfig_InitIsolatedConfig(&preconfig);
    PyConfig_InitIsolatedConfig(&config);
    preconfig.utf8_mode = 1;
    config.use_system_logger = 1;      // print() → os_log, visible in Xcode's console
    config.buffered_stdio = 0;
    config.write_bytecode = 0;         // the app bundle is read-only
    config.install_signal_handlers = 1;

    status = Py_PreInitialize(&preconfig);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] Python pre-init failed: %s", status.err_msg); PyConfig_Clear(&config); return; }

    NSString *resourcePath = [[NSBundle mainBundle] resourcePath];
    NSString *home = [resourcePath stringByAppendingPathComponent:@"python"];
    w = Py_DecodeLocale([home UTF8String], NULL);
    status = PyConfig_SetString(&config, &config.home, w);
    PyMem_RawFree(w);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] PYTHONHOME: %s", status.err_msg); PyConfig_Clear(&config); return; }

    w = Py_DecodeLocale([scriptPath UTF8String], NULL);
    status = PyConfig_SetString(&config, &config.run_filename, w);
    PyMem_RawFree(w);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] run_filename: %s", status.err_msg); PyConfig_Clear(&config); return; }

    status = PyConfig_Read(&config);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] config read: %s", status.err_msg); PyConfig_Clear(&config); return; }

    char *argv[] = { (char *)"resonance" };
    status = PyConfig_SetBytesArgv(&config, 1, argv);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] argv: %s", status.err_msg); PyConfig_Clear(&config); return; }

    // (Python 3.15 may recompute the search path during init and drop this; ios_main.py adds its
    // own folder too, so either way server.py is found. Don't set module_search_paths_set: that
    // would replace the standard library's paths with this one folder.)
    w = Py_DecodeLocale([appPath UTF8String], NULL);
    status = PyWideStringList_Insert(&config.module_search_paths, 0, w);
    PyMem_RawFree(w);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] sys.path: %s", status.err_msg); PyConfig_Clear(&config); return; }

    status = Py_InitializeFromConfig(&config);
    PyConfig_Clear(&config);
    if (PyStatus_Exception(status)) { NSLog(@"[Resonance] Python init failed: %s", status.err_msg); return; }

    chdir([appPath UTF8String]);
    NSLog(@"[Resonance] Python %s started", Py_GetVersion());
    int code = Py_RunMain();          // returns only if the server exits
    NSLog(@"[Resonance] Python exited with %d", code);
}

void ResonanceStartPython(NSString *scriptPath, NSString *appPath) {
    NSThread *t = [[NSThread alloc] initWithBlock:^{ ResonanceRunPython(scriptPath, appPath); }];
    t.name = @"python";
    t.stackSize = 16 * 1024 * 1024;   // CPython's recursion needs more than the 512 KB default
    t.qualityOfService = NSQualityOfServiceUserInitiated;
    [t start];
}
