// Starts the embedded CPython interpreter (python.org's iOS XCframework) on its own thread
// and runs Resonance's server inside the app process.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// scriptPath: the .py file to run as __main__. appPath: added to the front of sys.path.
void ResonanceStartPython(NSString *scriptPath, NSString *appPath);
NS_ASSUME_NONNULL_END
