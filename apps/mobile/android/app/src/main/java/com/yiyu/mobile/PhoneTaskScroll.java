package com.yiyu.mobile;

import android.os.Build;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

/** Evidence belongs to the exact selected scroll surface, window and action direction. */
final class PhoneTaskScroll implements AutoCloseable {
    private final AccessibilityNodeInfo source;
    private final String owner;
    private final int window, direction;
    final PhoneTaskSnapshot.Control target;
    private final String before;
    int firstVisible = -1;
    private boolean moved, matchingEvent, directedEvent;

    PhoneTaskScroll(AccessibilityNodeInfo source, PhoneTaskSnapshot screen, PhoneTaskSnapshot.Control target, String action) {
        this.source = AccessibilityNodeInfo.obtain(source);
        owner = screen.owner; window = screen.window; this.target = target;
        direction = "scroll_down".equals(action) ? 1 : -1;
        before = screen.surfaceKey(target);
    }

    static boolean isScroll(String action) { return "scroll_up".equals(action) || "scroll_down".equals(action); }

    void onEvent(AccessibilityEvent event) {
        if (event.getWindowId() != window || !owner.equals(PhoneTaskSnapshot.value(event.getPackageName()))) return;
        AccessibilityNodeInfo candidate = event.getSource();
        if (candidate == null) return;
        try {
            if (!source.equals(candidate) || PhoneTaskSnapshot.protectedNode(candidate)) return;
            matchingEvent = true;
            firstVisible = event.getFromIndex();
            if (Build.VERSION.SDK_INT >= 28) {
                int delta = event.getScrollDeltaY();
                directedEvent |= delta > 1 || delta < -1;
                moved |= PhoneTaskEvidence.directedScroll(direction, delta);
            }
        } finally { candidate.recycle(); }
    }

    boolean verified(PhoneTaskSnapshot next) {
        if (next.window != window || !next.owner.equals(owner) || !next.hasSurface(target)) return false;
        String after = next.surfaceKey(target);
        return moved || !directedEvent && matchingEvent && !after.isEmpty() && !before.equals(after);
    }

    @Override public void close() { source.recycle(); }
}
