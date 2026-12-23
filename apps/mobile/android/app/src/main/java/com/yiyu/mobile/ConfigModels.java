package com.yiyu.mobile;

/** The approved identifiers stay unchanged in the protected record and follow-up checks. */
final class ConfigModels {
    private ConfigModels() {}

    static boolean currentDeepSeek(String model) {
        return model.matches("deepseek-(flash|v4-pro|v4-flash|v4-flash-vision-exp)");
    }

    static boolean supportsChat(String model) {
        return currentDeepSeek(model) || "deepseek-chat".equals(model) || "deepseek-reasoner".equals(model);
    }

    static boolean supportsVoice(String voice, String stt, String tts) {
        return voice.matches("[A-Za-z0-9_-]{10,100}")
            && stt.matches("scribe_(v1|v2|v2_realtime|v3|v3_live)")
            && tts.matches("eleven_(multilingual_v2|flash_v2|flash_v2_5|turbo_v2_5|v3|v3_conversational|v4|v4_turbo)");
    }

    // A recorded WAV requires the corresponding non-streaming model.
    static String fileTranscription(String model) {
        if ("scribe_v3_live".equals(model)) return "scribe_v3";
        return "scribe_v2_realtime".equals(model) ? "scribe_v2" : model;
    }
}
