package com.yiyu.mobile;

/** Host JVM checks for the model policy used by Android import and service calls. */
public final class ConfigModelsCheck {
    public static void main(String[] args) {
        for (String id : new String[] {"deepseek-flash", "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"}) {
            if (!ConfigModels.supportsChat(id) || !ConfigModels.currentDeepSeek(id)) throw new AssertionError(id);
        }
        for (String id : new String[] {"deepseek-chat", "deepseek-reasoner"}) {
            if (!ConfigModels.supportsChat(id) || ConfigModels.currentDeepSeek(id)) throw new AssertionError(id);
        }
        String voice = "0123456789abcdefghij", realtime = "scribe_v2_realtime", tts = "eleven_v3_conversational";
        if (!ConfigModels.supportsVoice(voice, realtime, tts)) throw new AssertionError("desktop voice");
        if (!"scribe_v2".equals(ConfigModels.fileTranscription(realtime))) throw new AssertionError("file endpoint");
        for (String model : new String[]{"scribe_v1", "scribe_v2", "scribe_v3"}) {
            if (!ConfigModels.supportsVoice(voice, model, "eleven_multilingual_v2")
                || !model.equals(ConfigModels.fileTranscription(model))) throw new AssertionError(model);
        }
        if (ConfigModels.supportsVoice("../" + voice, realtime, tts)
            || ConfigModels.supportsVoice(voice, "scribe_v1_realtime", tts)
            || ConfigModels.supportsVoice(voice, realtime, "eleven_unknown")
            || ConfigModels.supportsChat("deepseek-flash-extra")) throw new AssertionError("unapproved identifier");
        System.out.println("Config models: desktop settings, file transcription, legacy and rejection checks passed");
    }
}
