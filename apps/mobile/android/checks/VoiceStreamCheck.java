package com.yiyu.mobile;

/** Pure Java checks for the recorder's local limits, independent of devices and paid network calls. */
public final class VoiceStreamCheck {
    static void require(boolean ok) {
        if (!ok) throw new AssertionError();
    }
    public static void main(String[] args) {
        require(ConfigModels.supportsVoice("1234567890", "scribe_v3_live", "eleven_v4_turbo"));
        require(!ConfigModels.supportsVoice("1234567890", "scribe_v3_live&x=1", "eleven_v4_turbo"));
        require(ConfigModels.fileTranscription("scribe_v3_live").equals("scribe_v3"));
        require(ConfigModels.fileTranscription("scribe_v2_realtime").equals("scribe_v2"));
        VoiceGate gate = new VoiceGate(true, false);
        for (int i=0; i<2999; i++) require(gate.accept(0)==VoiceGate.WAIT);
        require(gate.accept(0)==VoiceGate.IDLE_END);
        gate = new VoiceGate(true, false);
        for (int i=0; i<12; i++) gate.accept(2500);
        for (int i=0; i<119; i++) require(gate.accept(0)==VoiceGate.CONTINUE);
        require(gate.accept(0)==VoiceGate.END);
        gate = new VoiceGate(false, true);
        for (int i=0; i<44; i++) require(gate.accept(0)==VoiceGate.CONTINUE);
        require(gate.accept(0)==VoiceGate.END);
        gate = new VoiceGate(true, true);
        for (int i=0; i<999; i++) require(gate.accept(1000)==VoiceGate.CONTINUE);
        require(gate.accept(1000)==VoiceGate.END);
        System.out.println("VOICE_STREAM_CHECK_OK");
    }
}
