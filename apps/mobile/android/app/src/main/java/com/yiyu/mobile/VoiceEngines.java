package com.yiyu.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

/** The model/voice may come from a paired device. Microphone behaviour is always local. */
final class VoiceEngines {
    final String voice, stt, tts;
    final boolean interrupt;
    VoiceEngines(Context context) {
        SharedPreferences local = context.getSharedPreferences(SecretStore.VOICE, 0);
        voice = ConfigHandoff.setting(context, "voice", "voice", "");
        String input = ConfigHandoff.setting(context, "voice", "sttModel", "scribe_v3_live");
        String output = ConfigHandoff.setting(context, "voice", "ttsModel", "eleven_v4_turbo");
        boolean upgrade = !local.contains("voiceVersion") && "scribe_v2_realtime".equals(input)
            && "eleven_v3_conversational".equals(output);
        stt = upgrade ? "scribe_v3_live" : input;
        tts = upgrade ? "eleven_v4_turbo" : output;
        interrupt = local.getBoolean("allowVoiceInterrupt", false);
    }
    String publicSettings() {
        try {
            return new JSONObject().put("voice", voice).put("stt", stt).put("tts", tts)
                .put("interrupt", interrupt).toString();
        } catch (Exception ignored) { return "{}"; }
    }
    static boolean save(Context context, String key, String voice, String stt, String tts, boolean interrupt) {
        if (voice == null || stt == null || tts == null || !ConfigModels.supportsVoice(voice, stt, tts)) return false;
        try {
            String value = key == null || key.isEmpty() ? SecretStore.read(context, SecretStore.VOICE) : key;
            if (value == null || value.isEmpty()) return false;
            context.stopService(new android.content.Intent(context, VoiceService.class));
            SecretStore.save(context, SecretStore.VOICE, value, voice);
            return context.getSharedPreferences(SecretStore.VOICE, 0).edit()
                .putString("sttModel", stt).putString("ttsModel", tts).putInt("voiceVersion", 2)
                .putBoolean("allowVoiceInterrupt", interrupt).commit();
        } catch (Exception ignored) { return false; }
    }
    boolean live() { return "scribe_v3_live".equals(stt) || "scribe_v2_realtime".equals(stt); }
    boolean dialogue() {
        return "eleven_v4_turbo".equals(tts) || "eleven_v4".equals(tts) || "eleven_v3_conversational".equals(tts);
    }
}
