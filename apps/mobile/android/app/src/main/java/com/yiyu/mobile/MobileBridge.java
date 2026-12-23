package com.yiyu.mobile;

import android.content.Intent;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

public class MobileBridge extends ModelBridge {
    private final MainActivity activity;
    private final WebView web;
    private volatile boolean closed;
    private final VoiceEvents.Listener voice = event -> publishVoice(event);
    private final PhoneTaskStatus.Listener phoneTask = this::publishPhoneTask;
    MobileBridge(MainActivity activity, WebView web) { super(activity, web); this.activity = activity; this.web = web; VoiceEvents.add(voice); PhoneTaskStatus.add(phoneTask); }
    private void publishVoice(org.json.JSONObject event) { web.post(() -> { if (!closed) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('yiyu-voice',{detail:" + event.toString() + "}))", null); }); }
    @JavascriptInterface public void stageVisible(boolean open, boolean motion, boolean keep) {
        activity.runOnUiThread(() -> { if (!closed) activity.stage.set(open,motion,keep); });
    }
    @JavascriptInterface public boolean offerStage() {
        if (MainActivity.foreground) return true;
        activity.runOnUiThread(() -> { if (!closed) activity.stage.offer(); });
        return false;
    }
    @JavascriptInterface public void stageTap() {
        activity.runOnUiThread(() -> { if (!closed && RoseStage.visible()) web.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK); });
    }
    @JavascriptInterface public void stageCamera(boolean enabled) {
        activity.runOnUiThread(() -> { if (!closed) activity.stage.camera(enabled); });
    }
    @JavascriptInterface public void wakeListen(boolean start) {
        activity.runOnUiThread(() -> {
            if (closed) return;
            if (start) activity.stage.greeting.start(); else activity.stage.greeting.stop("");
        });
    }
    @JavascriptInterface public void voiceReady() { activity.runOnUiThread(() -> { publishVoice(VoiceEvents.snapshot()); activity.voiceReady(); }); }
    @JavascriptInterface public void startVoice() { activity.runOnUiThread(activity::requestVoice); }
    @JavascriptInterface public void stopVoice() { activity.stopService(new Intent(activity, VoiceService.class)); }
    @JavascriptInterface public void voiceReply(String id, String text) { VoiceService.reply(id, text); }
    @JavascriptInterface public void voiceReject(String id) { VoiceService.reject(id, "这轮需要处理或隐私确认，已停止采集。请在一隅中查看。" ); }
    @JavascriptInterface public void interruptVoice(String session) { VoiceService.interrupt(session); }
    @JavascriptInterface public String voiceEngines() { return new VoiceEngines(activity).publicSettings(); }
    @JavascriptInterface public boolean saveVoiceEngines(String key, String voice, String stt, String tts, boolean interrupt) {
        return VoiceEngines.save(activity, key, voice, stt, tts, interrupt);
    }
    @JavascriptInterface public boolean voiceConfigured() { return VoiceBackend.configured(activity); }
    @JavascriptInterface public boolean saveVoiceConfig(String key, String voiceId) {
        if (voiceId == null || !voiceId.matches("[A-Za-z0-9_-]{10,100}")) return false;
        try { activity.stopService(new Intent(activity, VoiceService.class)); String value = key == null || key.isEmpty() ? SecretStore.read(activity, SecretStore.VOICE) : key; SecretStore.save(activity, SecretStore.VOICE, value, voiceId); return true; }
        catch (Exception error) { return false; }
    }
    @JavascriptInterface public boolean clearVoiceConfig() { try { activity.stopService(new Intent(activity, VoiceService.class)); SecretStore.save(activity, SecretStore.VOICE, ""); return true; } catch (Exception error) { return false; } }
    private void publishPhoneTask(org.json.JSONObject status) {
        web.post(() -> { if (!closed) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('yiyu-phone-task',{detail:" + status.toString() + "}))", null); });
    }
    @JavascriptInterface public String linkCapabilities() { return activity.deviceLink.capabilities(); }
    @JavascriptInterface public void linkRun(String id, String action, String value) { activity.deviceLink.run(id, action, value, true); }
    @JavascriptInterface public void linkRunConfirmed(String id, String action, String value, boolean confirmedBySender) { activity.deviceLink.run(id, action, value, confirmedBySender); }
    @JavascriptInterface public boolean linkRunRemoteTask(String id, String from, long expires, String action, String goal, boolean confirmed) {
        return activity.deviceLink.runRemote(id, from, expires, action, goal, confirmed);
    }
    @JavascriptInterface public boolean linkCancelTask(String id, String from) {
        return LinkRemoteTasks.cancel(activity, id, from, System.currentTimeMillis() + 86_400_000L);
    }
    @JavascriptInterface public String linkBufferedEvents() { return LinkBufferedInbox.peek(activity); }
    @JavascriptInterface public boolean linkAcknowledgeBufferedEvents(String ids) { return LinkBufferedInbox.acknowledge(activity, ids); }
    @JavascriptInterface public boolean clearLinkNativeConfig() { return LinkBackgroundClient.clearConfig(activity); }
    @JavascriptInterface public boolean linkStage(String id, String name, String bytes) { return activity.deviceLink.stage(id, name, bytes); }
    @JavascriptInterface public void linkDiscard(String id) { activity.deviceLink.discard(id); }
    @JavascriptInterface public void linkSave(String id) { activity.deviceLink.save(id); }
    @JavascriptInterface public String linkAutoSave(String id, String name, String mime) { return activity.deviceLink.autoSave(id, name, mime); }
    @JavascriptInterface public String linkCommitReceivedFile(String id, String route, String payload) { return activity.deviceLink.commitReceived(id, route, payload); }
    @JavascriptInterface public String linkReceivedFiles(String space, String device) { return LinkReceivedFiles.receipts(activity, space, device); }
    @JavascriptInterface public boolean linkRetainFileOffer(String envelope) { return LinkFileInbox.retainFromForeground(activity, envelope); }
    @JavascriptInterface public boolean linkCancelFile(String route) { return LinkFileInbox.cancelFromForeground(activity, route); }
    @JavascriptInterface public boolean linkOpenSaved(String target) { return activity.deviceLink.openSaved(target); }
    @JavascriptInterface public String linkDownloadAccess() { return LinkDownloads.access(); }
    @JavascriptInterface public void openLinkDownloadSettings() { activity.deviceLink.downloads.settings(); }
    @JavascriptInterface public void linkFindDownload(String ticket, String request, String name) {
        activity.deviceLink.downloads.find(ticket, request, name);
    }
    @JavascriptInterface public String linkReadDownload(String ticket, String request, int offset) {
        return activity.deviceLink.downloads.read(ticket, request, offset);
    }
    @JavascriptInterface public void linkDropDownload(String ticket) { activity.deviceLink.downloads.drop(ticket); }
    @JavascriptInterface public String linkPublicKey() { return LinkBackgroundClient.getPublicKey(activity); }
    @JavascriptInterface public String linkSeal(String peerId, String peerPublicKey, String aadB64, String dataB64) { return LinkBackgroundClient.sealForPeer(activity, peerId, peerPublicKey, aadB64, dataB64); }
    @JavascriptInterface public String linkOpen(String peerId, String peerPublicKey, String aadB64, String ivB64, String bodyB64) { return LinkBackgroundClient.openFromPeer(activity, peerId, peerPublicKey, aadB64, ivB64, bodyB64); }
    @JavascriptInterface public boolean syncLinkNativeConfig(String configJson) { return LinkBackgroundClient.syncConfig(activity, configJson); }
    @JavascriptInterface public String drainLinkBackgroundEvents() { return LinkBackgroundClient.drainBgEvents(activity); }
    @JavascriptInterface public String linkReplyNotification(String key, String text) {
        NotificationMirrorService.ReplyResult r = NotificationMirrorService.reply(activity, key, text);
        try { return new org.json.JSONObject().put("ok", r.ok).put("note", r.note).toString(); } catch (Exception ignored) { return "{\"ok\":false,\"note\":\"回复失败\"}"; }
    }
    @JavascriptInterface public String linkMirrorStatus() { return NotificationMirrorService.getConfigStatus(activity).toString(); }
    @JavascriptInterface public void openNotificationListenerSettings() {
        activity.runOnUiThread(() -> {
            try { activity.startActivity(new Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)); } catch (RuntimeException ignored) { }
        });
    }
    @JavascriptInterface public void openLinkAppSettings() {
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    android.net.Uri.parse("package:" + activity.getPackageName())));
            } catch (RuntimeException ignored) { }
        });
    }
    @JavascriptInterface public boolean setLinkMirrorConfig(String json) { return NotificationMirrorService.updateConfig(activity, json); }
    @JavascriptInterface public String listLaunchableApps() { return activity.deviceLink.listLaunchableAppsJson(); }
    @JavascriptInterface public boolean setLinkKeepAlive(boolean enabled) { return LinkKeepAliveService.setEnabled(activity, enabled); }
    @JavascriptInterface public String phoneTaskStatus() { return PhoneTaskStatus.snapshot().toString(); }
    @JavascriptInterface public String phoneTaskAccess() { return PhoneAccess.state(activity); }
    @JavascriptInterface public boolean phoneModelConfigured() { return ChatService.current(activity).ready(activity); }
    @JavascriptInterface public void openPhoneTaskAccess() { if (!closed) PhoneAccess.settings(activity); }
    @JavascriptInterface public void openPhoneTask(String goal) { activity.runOnUiThread(() -> activity.openPhoneTask(goal)); }
    @JavascriptInterface public boolean openPhoneTaskForTurn(String turn, String goal) {
        if (turn == null || !turn.matches("[a-f0-9-]{36}") || goal == null || goal.length() > 600) return false;
        activity.runOnUiThread(() -> activity.openPhoneTask(goal, turn));
        return true;
    }
    @JavascriptInterface public String phoneTaskReceipt(String turn) { return PhoneTaskStatus.receipt(turn); }
    @JavascriptInterface public void stopPhoneTask() { activity.runOnUiThread(() -> { PhoneTaskService service = PhoneTaskService.get(); if (service != null) service.stop("手机代办已停止。", true); }); }
    @Override void dispose() { closed = true; VoiceEvents.remove(voice); PhoneTaskStatus.remove(phoneTask); super.dispose(); }
    @JavascriptInterface public void showPet() { activity.runOnUiThread(activity::requestPet); }
    @JavascriptInterface public void hidePet() { activity.stopService(new Intent(activity, PetService.class)); activity.stopService(new Intent(activity, VoiceService.class)); }
    @JavascriptInterface public String chatSettings() { return ChatService.status(activity); }
    @JavascriptInterface public boolean configureChat(String id, String model, String key, boolean clear) {
        try { return ChatService.parse(id).update(activity, model.trim(), key.trim(), clear); }
        catch (Exception error) { return false; }
    }
    @JavascriptInterface public boolean saveApiKey(String key) {
        try { ChatBackend.saveKey(activity, key); return true; } catch (Exception error) { return false; }
    }
    @JavascriptInterface public String configHandoff(String operation, String input) { return ConfigHandoff.run(activity, operation, input); }
    @JavascriptInterface public boolean configurePet(String style, double scale, boolean motion) {
        return PetPreferences.configure(activity, style, scale, motion);
    }
    @JavascriptInterface public String desktopSenseStatus() { return DesktopSense.status(activity); }
    @JavascriptInterface public void setDesktopSense(boolean enabled) { activity.runOnUiThread(() -> DesktopSense.request(activity, enabled)); }
}
