#include <jni.h>
#include <stddef.h>

/* Rust owns the returned ASCII string for the lifetime of this process. */
extern const char *windlane_start(const char *data_dir);

JNIEXPORT jstring JNICALL Java_app_windlane_mobile_MainActivity_nativeStart(
        JNIEnv *env, jclass type, jstring directory) {
    (void)type;
    if (!directory) return NULL;
    const char *data_dir = (*env)->GetStringUTFChars(env, directory, NULL);
    if (!data_dir) return NULL;
    const char *session = windlane_start(data_dir);
    (*env)->ReleaseStringUTFChars(env, directory, data_dir);
    return session ? (*env)->NewStringUTF(env, session) : NULL;
}
