package com.yiyu.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;
import org.json.JSONObject;

final class PhoneTaskController {
    private static final long WINDOW_WAIT = 5_000, TURN_LIMIT = 180_000;
    private static final int ACTION_LIMIT = 24;
    private final PhoneTaskService service;
    private final PhoneTaskOverlay overlay;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService planner = Executors.newSingleThreadExecutor();
    private final List<PhoneTaskApps.App> apps;
    private final boolean localPreview;
    private final BiConsumer<String, String> outcome;
    private final String remoteKey;
    private final PhoneTaskMemory memory = new PhoneTaskMemory();
    private PhoneTaskPlayback playback;
    private String goal, lastAction = "已打开用户指定的应用。";
    private int app, actions, retries, modelFailures;
    private long revision, requestId, windowDeadline, turnDeadline, appSwitchEarliestCheck;
    private PhoneTaskSnapshot snapshot;
    private PhoneTaskSnapshot.Control filledControl, verifiedSearch;
    private int searchWindow;
    private PhoneTaskSnapshot.Control scrollAnchor;
    private PhoneTaskScroll scroll;
    private int scrollWindow, firstVisible = -1;
    private String filledValue = "", pendingAction = "";
    private ChatBackend.Request request;
    private boolean active, paused, switching, waitingForChange, unresolvedDispatch, earlierUnresolved;

    PhoneTaskController(PhoneTaskService service, String goal, List<PhoneTaskApps.App> apps, boolean localPreview, String remoteKey, BiConsumer<String, String> outcome) {
        this.service = service; this.goal = goal; this.apps = new ArrayList<>(apps); this.localPreview = localPreview; this.outcome = outcome; this.remoteKey = remoteKey;
        playback = apps.size() == 1 ? PhoneTaskPlayback.parse(goal, apps.get(0).label) : null;
        overlay = new PhoneTaskOverlay(service);
    }
    boolean active() { return active; }

    boolean start(Context initiator) {
        if (apps.isEmpty() || apps.size() > 5 || goal.isEmpty() || !service.unlocked() || !overlay.show()) { planner.shutdownNow(); return false; }
        active = true;
        turnDeadline = SystemClock.elapsedRealtime() + TURN_LIMIT;
        main.postDelayed(this::expire, TURN_LIMIT);
        if (!switchApp(initiator, 0)) { finish("failed", "没能打开所选 App。", true); return false; }
        return true;
    }

    private boolean switchApp(Context context, int next) {
        if (next < 0 || next >= apps.size() || !valid()) return false;
        if (!PhoneTaskApps.open(context, apps.get(next))) return false;
        app = next; snapshot = null; switching = true; waitingForChange = false;
        resetScroll();
        appSwitchEarliestCheck = SystemClock.elapsedRealtime() + 450;
        windowDeadline = SystemClock.elapsedRealtime() + WINDOW_WAIT;
        status("working", "正在打开「" + apps.get(app).label + "」");
        schedule(480);
        return true;
    }

    private final Runnable observe = this::observe;
    private final Runnable checkWindow = this::checkWindow;
    private void schedule(long delay) { main.removeCallbacks(observe); main.postDelayed(observe, delay); }
    void windowChanged() {
        if (!active || switching) return;
        main.removeCallbacks(checkWindow);
        main.postDelayed(checkWindow, 180);
    }
    void scrolled(AccessibilityEvent event) {
        if (scroll == null || paused || !valid()) return;
        scroll.onEvent(event);
        if (waitingForChange) schedule(180);
    }
    private void checkWindow() {
        if (!valid() || switching) return;
        AccessibilityNodeInfo root = service.currentApplication(apps.get(app).owner());
        if (root != null) { root.recycle(); return; }
        overlay.preview(null);
        if (!paused) pause("前台离开了本轮 App。回到「" + apps.get(app).label + "」后可继续。", false);
    }

    private boolean valid() {
        if (!active) return false;
        if (!LinkRemoteTasks.authorized(remoteKey)) { stop("联动授权已结束，代办已停止。", true); return false; }
        if (!service.unlocked() || PhoneTaskService.get() != service) { stop("手机代办已停止。", true); return false; }
        if (SystemClock.elapsedRealtime() >= turnDeadline) { expire(); return false; }
        return true;
    }

    private PhoneTaskSnapshot read() {
        AccessibilityNodeInfo root = service.currentApplication(apps.get(app).owner());
        if (root == null) return null;
        try {
            if (scroll != null && scroll.firstVisible >= 0 && snapshot != null && snapshot.window == root.getWindowId()) {
                return PhoneTaskSnapshot.read(++revision, root, scroll.target, scroll.firstVisible);
            }
            return PhoneTaskSnapshot.read(++revision, root, root.getWindowId() == scrollWindow ? scrollAnchor : null, firstVisible);
        }
        catch (IllegalStateException | SecurityException error) { return null; }
        finally { root.recycle(); }
    }

    private void observe() {
        if (!valid() || paused || request != null) return;
        long now = SystemClock.elapsedRealtime();
        if (switching && now < appSwitchEarliestCheck) { schedule(appSwitchEarliestCheck - now); return; }
        PhoneTaskSnapshot next = read();
        if (next == null) {
            if ((switching || waitingForChange) && now < windowDeadline) { schedule(240); return; }
            pause("还没确认「" + apps.get(app).label + "」在前台。你可以打开它再继续。", false); return;
        }
        if (switching) lastAction = "已核对目标 App 在前台。请从当前界面继续任务。";
        switching = false;
        if (next.sensitive) { pause("这一页包含受保护或登录控件。请自行处理，再点继续。", false); return; }
        if (playback != null) {
            List<PhoneTaskPlayback.Item> items = next.playbackItems();
            if (playback.blocked(items)) {
                pause("当前页面涉及登录、付费或授权。请亲自处理，尚未确认播放。", false);
                return;
            }
            if (playback.verified(items)) {
                finish("completed", playback.result(apps.get(app).label), false);
                return;
            }
            if (playback.started() && playback.next(items) == null) {
                if (now < windowDeadline) schedule(300);
                else finish("uncertain", "已尝试播放，但未能从目标播放器确认播放状态或曲名。", false);
                return;
            }
        }
        if (!next.hasContent()) {
            if (now < windowDeadline && (snapshot == null || waitingForChange)) { schedule(240); return; }
            snapshot = next; pause("这一页没有可读控件。请在 App 内操作，再让我继续。", true); return;
        }
        if (waitingForChange) {
            if (!verifyPending(next)) {
                if (now < windowDeadline) { schedule(230); return; }
                pause("动作已发出，但没有核对到预期的界面证据。请核对现场后继续。", true); return;
            }
            clearPending();
        }
        snapshot = next;
        if (actions >= ACTION_LIMIT) { finish("uncertain", "本轮达到操作上限，当前结果还需核对。", false); return; }
        if (playback == null) { ask(next); return; }
        PhoneTaskPlayback.Step step = playback.next(next.playbackItems());
        if (step == null) {
            if (now < windowDeadline) schedule(300);
            else finish("uncertain", "未找到唯一匹配的歌曲、搜索入口或播放控件，未确认播放。", false);
            return;
        }
        prepareAction(next, new PhoneTaskPlanner.Choice(step.action(), step.id(), step.value(), "", 0, next.revision), step);
    }

    private boolean verifyPending(PhoneTaskSnapshot next) {
        if ("fill".equals(pendingAction)) {
            if (!verifyFill(next)) return false;
            unresolvedDispatch = earlierUnresolved;
            return true;
        }
        if (scroll != null) {
            if (!scroll.verified(next)) return false;
            scrollAnchor = scroll.target; scrollWindow = next.window; firstVisible = scroll.firstVisible;
            lastAction = "已核对所选区域发生滚动，请查看当前位置。";
            return true;
        }
        if (snapshot == null || snapshot.key().equals(next.key())) return false;
        lastAction = "操作后观察到新的界面，请核对用户目标是否达成。";
        return true;
    }

    private void clearPending() {
        if (scroll != null) { scroll.close(); scroll = null; }
        waitingForChange = false; pendingAction = ""; filledControl = null; filledValue = "";
    }

    private void resetScroll() { verifiedSearch = null; clearPending(); scrollAnchor = null; firstVisible = -1; }

    private boolean verifyFill(PhoneTaskSnapshot next) {
        if (filledControl == null || snapshot == null || next.window != snapshot.window) return false;
        AccessibilityNodeInfo root = service.currentApplication(next.owner);
        if (root == null) return false;
        try {
            if (root.getWindowId() != next.window) return false;
            AccessibilityNodeInfo node = PhoneTaskSnapshot.resolveFilled(root, next, filledControl);
            if (node == null) return false;
            try {
                if (!filledValue.equals(PhoneTaskSnapshot.value(node.getText()))) return false;
                verifiedSearch = filledControl;
                searchWindow = next.window;
                lastAction = "已核对搜索或输入框中的文字，接下来检查任务目标是否达成。";
                return true;
            } finally { node.recycle(); }
        } catch (IllegalStateException | SecurityException error) { return false; }
        finally { root.recycle(); }
    }

    private void ask(PhoneTaskSnapshot observed) {
        status("working", "正在查看「" + apps.get(app).label + "」");
        final ChatBackend.Request call = new ChatBackend.Request();
        request = call;
        final long id = ++requestId;
        String currentGoal = goal, recent = lastAction;
        final JSONObject workingMemory;
        try { workingMemory = memory.view(); }
        catch (Exception unavailable) { pause("无法整理本次任务进度。请稍后继续。", false); return; }
        List<PhoneTaskApps.App> scope = new ArrayList<>(apps);
        int index = app;
        planner.execute(() -> {
            try {
                PhoneTaskPlanner.Choice answer = PhoneTaskPlanner.choose(service, currentGoal, scope, index, observed, recent, workingMemory, call);
                main.post(() -> {
                    if (requestId != id || !valid() || paused) return;
                    request = null;
                    modelFailures = 0;
                    handle(observed, answer);
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (requestId != id || !valid() || paused) return;
                    request = null;
                    if (++modelFailures == 1) {
                        status("working", "将重新观察当前页面并再试一次。");
                        schedule(650);
                    } else pause("模型暂未给出可用的下一步。你可以继续重试，或在 App 里接手。", false);
                });
            }
        });
    }

    private void handle(PhoneTaskSnapshot observed, PhoneTaskPlanner.Choice answer) {
        PhoneTaskSnapshot current = read();
        if (current == null || current.sensitive) { pause("前台界面已变化，请核对当前 App 后继续。", false); return; }
        if (!current.key().equals(observed.key()) || answer.revision != observed.revision) {
            if (++retries > 3) pause("页面持续变化，等它稳定后再继续。", true);
            else schedule(130);
            return;
        }
        retries = 0;
        String appLabel = apps.get(app).label;
        if (!answer.evidence.isEmpty()) memory.remember(current, appLabel, answer.evidence);
        switch (answer.action) {
            case "finish":
                String source = current.supportsEvidence(answer.evidence) ? appLabel : unresolvedDispatch ? "" : memory.appForQuote(answer.evidence);
                if (!source.isEmpty()) { finish("completed", PhoneTaskEvidence.present(source, answer.evidence), false); return; }
                pause("暂时没有可核对的界面证据，请确认结果后再继续。", true); return;
            case "handoff":
                pause("这一步需要你在「" + apps.get(app).label + "」里接手。完成后可以继续。", true); return;
            case "switch":
                int next = answer.app - 1;
                if (next < 0 || next >= apps.size() || next == app) { pause("无法确认要切换的目标 App。", false); return; }
                String target = apps.get(next).label;
                if (memory.repeated(appLabel, current, "switch", target)) {
                    pause("同一现场已多次切换 App。请核对下一步后继续。", false);
                    return;
                }
                if (switchApp(service, next)) {
                    memory.record(appLabel, current, "switch", target);
                    actions++;
                } else pause("系统未能切换到目标 App。", false);
                return;
            default: prepareAction(observed, answer, null);
        }
    }

    private void prepareAction(PhoneTaskSnapshot observed, PhoneTaskPlanner.Choice answer, PhoneTaskPlayback.Step step) {
        boolean back = "back".equals(answer.action);
        PhoneTaskSnapshot.Control control = observed.byId(answer.target);
        if (!back && (control == null || !control.actions.contains(answer.action)
            || ("click".equals(answer.action) || "select".equals(answer.action) || "long_click".equals(answer.action)) && control.label.isEmpty())) {
            pause("当前界面没有可核对的操作目标，请在 App 内选择。", true); return;
        }
        if ("search".equals(answer.action) && (verifiedSearch == null || searchWindow != observed.window
            || !verifiedSearch.sameSurface(control))) {
            pause("未能核对当前搜索框，请自行提交搜索。", true); return;
        }
        String label = back ? "返回" : control.label;
        PhoneActionPolicy.Decision decision = PhoneActionPolicy.decide(answer.action, label, back ? "" : control.viewId,
            !back && control.editable, !back && control.checkable, answer.text, goal);
        // Only native playback matching may identify the requested song as
        // the intended action. Never relax a protected or model-selected action.
        if (step != null && step.start() && decision != PhoneActionPolicy.Decision.HANDOFF) {
            decision = playback.trustedStart(step, observed.playbackItems())
                ? PhoneActionPolicy.Decision.ALLOW : PhoneActionPolicy.Decision.CONFIRM;
        }
        int attemptsAllowed = unresolvedDispatch && decision == PhoneActionPolicy.Decision.CONFIRM ? 1 : 2;
        if (memory.repeated(apps.get(app).label, observed, answer.action, targetLabel(control), attemptsAllowed)) {
            pause("这个页面上的同一步已重复尝试。请核对当前页面再继续。", true);
            return;
        }
        if (decision == PhoneActionPolicy.Decision.HANDOFF) {
            pause("这一步需要你亲自操作。完成后可以继续。", true); return;
        }
        if (decision == PhoneActionPolicy.Decision.CONFIRM) {
            String name = label.isEmpty() ? "当前输入框" : label;
            paused = true;
            String description = "fill".equals(answer.action) ? "将「" + PhoneActionPolicy.outbound(answer.text, 96) + "」填入「" + name + "」" : "操作「" + name + "」";
            status("waiting", "「" + apps.get(app).label + "」" + description + "？");
            overlay.action("继续这步", () -> { paused = false; dispatch(observed, answer, true, step); });
            overlay.action("我来操作", () -> pause("你可以先操作，完成后继续。", true));
            overlay.action("停止", () -> stop("手机代办已停止。", true));
            return;
        }
        dispatch(observed, answer, false, step);
    }

    private void dispatch(PhoneTaskSnapshot observed, PhoneTaskPlanner.Choice answer, boolean confirmed, PhoneTaskPlayback.Step step) {
        if (!valid() || paused) return;
        PhoneTaskSnapshot current = read();
        if (current == null || current.sensitive || !current.key().equals(observed.key())
            || step != null && (!step.equals(playback.next(current.playbackItems()))
                || playback.verified(current.playbackItems())
                || step.start() && !confirmed && !playback.trustedStart(step, current.playbackItems()))) {
            pause("页面变了，这一步未执行。可以获取新控件后继续。", true); return;
        }
        AccessibilityNodeInfo root = service.currentApplication(apps.get(app).owner());
        if (root == null) { pause("前台界面已变化，这一步未执行。", false); return; }
        boolean sent = false, attempted = false;
        PhoneTaskSnapshot.Control control = observed.byId(answer.target);
        try {
            if (root.getWindowId() == observed.window && valid()) {
                if ("back".equals(answer.action)) {
                    attempted = true;
                    sent = service.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
                } else {
                    AccessibilityNodeInfo node = control == null ? null : PhoneTaskSnapshot.resolve(root, control, observed.owner);
                    if (node != null) try {
                        if (PhoneTaskScroll.isScroll(answer.action)) scroll = new PhoneTaskScroll(node, observed, control, answer.action);
                        attempted = true;
                        sent = PhoneTaskSnapshot.perform(node, answer.action, answer.text);
                    } finally { node.recycle(); }
                }
            }
        } catch (IllegalStateException | SecurityException unavailable) {
            if (attempted && confirmed) {
                unresolvedDispatch = true;
                memory.record(apps.get(app).label, observed, answer.action, targetLabel(control));
            }
        }
        finally { root.recycle(); }
        if (!sent) { pause("系统没有确认这次操作，请核对页面后继续。", true); return; }
        memory.record(apps.get(app).label, observed, answer.action, targetLabel(control));
        verifiedSearch = null;
        if (step != null) playback.sent(step, observed.playbackItems());
        actions++; snapshot = observed; waitingForChange = true; pendingAction = answer.action;
        earlierUnresolved = unresolvedDispatch;
        unresolvedDispatch |= confirmed || step != null && step.start();
        if ("fill".equals(answer.action)) { filledControl = observed.byId(answer.target); filledValue = answer.text; }
        windowDeadline = SystemClock.elapsedRealtime() + ("fill".equals(answer.action) ? 2_600 : WINDOW_WAIT);
        status("working", "正在核对这一步的结果");
        schedule(320);
    }

    private static String targetLabel(PhoneTaskSnapshot.Control control) {
        if (control == null) return "返回";
        return control.label.isEmpty() ? "控件 " + control.id : control.label;
    }

    private void pause(String message, boolean visual) {
        if (!valid()) return;
        clearPending(); switching = false; paused = true;
        cancelRequest(); main.removeCallbacks(observe);
        overlay.preview(null); status("waiting", message);
        overlay.action("继续", this::resume);
        if (visual && localPreview && service.canPreview()) overlay.action("预览", () -> {
            if (!valid() || !paused) return;
            PhoneTaskSnapshot current = read();
            if (current == null || current.sensitive) return;
            service.preview(current.owner, current.window, image -> {
                if (!active || !paused || !service.unlocked()) { if (image != null) image.recycle(); return; }
                if (image != null) overlay.preview(image);
                else PhoneTaskStatus.publish("waiting", "系统未提供该页面的画面，请直接在原 App 操作。");
            });
        });
        overlay.action("停止", () -> stop("手机代办已停止。", true));
    }

    private void resume() {
        if (!valid()) return;
        for (int index = 0; index < apps.size(); index++) {
            AccessibilityNodeInfo current = service.currentApplication(apps.get(index).owner());
            if (current == null) continue;
            current.recycle();
            app = index; snapshot = null; resetScroll(); overlay.preview(null);
            paused = false; retries = 0; modelFailures = 0;
            lastAction = "用户继续代办，已重新核对选定 App，请根据当前界面操作。";
            windowDeadline = SystemClock.elapsedRealtime() + WINDOW_WAIT;
            schedule(160);
            return;
        }
        status("waiting", "请打开本轮选定的任一 App，再点继续。");
        overlay.action("继续", this::resume);
        overlay.action("停止", () -> stop("手机代办已停止。", true));
    }

    private void status(String phase, String text) {
        overlay.update(text);
        PhoneTaskStatus.publish(phase, text);
        if (outcome != null) outcome.accept("working".equals(phase) ? "running" : phase, text);
        if ("working".equals(phase)) {
            overlay.action("暂停", () -> pause("已暂停。你可以继续操作手机。", true));
            overlay.action("停止", () -> stop("手机代办已停止。", true));
        }
    }

    private void cancelRequest() {
        requestId++;
        if (request != null) { ChatBackend.Request activeRequest = request; request = null; activeRequest.cancel(); }
    }

    void stop(String reason, boolean hide) {
        if (!active) {
            if (hide) { overlay.hide(); service.clear(this); }
            return;
        }
        finish(unresolvedDispatch ? "uncertain" : "cancelled", unresolvedDispatch ? reason + "此前操作可能已生效，请核对当前 App。" : reason, hide);
    }

    private void expire() {
        finish(unresolvedDispatch ? "uncertain" : "expired", "已经达到本次代办时间上限，结果待核对。", false);
    }

    private void finish(String phase, String reason, boolean hide) {
        if (!active) return;
        active = false; paused = true; snapshot = null; playback = null; resetScroll(); goal = ""; apps.clear(); memory.clear();
        cancelRequest(); planner.shutdownNow(); main.removeCallbacksAndMessages(null);
        overlay.preview(null);
        PhoneTaskStatus.publish(phase, reason);
        if (outcome != null) outcome.accept(phase, reason);
        if (hide) { overlay.hide(); service.clear(this); return; }
        overlay.update(reason);
        overlay.action("关闭", () -> { overlay.hide(); service.clear(this); });
        main.postDelayed(() -> { overlay.hide(); service.clear(this); }, 60_000);
    }
}
