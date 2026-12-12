package com.yiyu.mobile;

import android.os.Build;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

/** Evidence belongs to the exact selected scroll surface, window and action direction. */
final class PhoneTaskScroll implements AutoCloseable {
    private final AccessibilityNodeInfo source;
    private final String owner;
    private final int window, direction;
    private final boolean horizontal;
    final PhoneTaskSnapshot.Control target;
    private final String before;
    int firstVisible = -1;
    private boolean moved, matchingEvent, directedEvent;

    PhoneTaskScroll(AccessibilityNodeInfo source, PhoneTaskSnapshot screen, PhoneTaskSnapshot.Control target, String action) {
        this.source = AccessibilityNodeInfo.obtain(source);
        owner = screen.owner; window = screen.window; this.target = target;
        direction = PhoneTaskEvidence.scrollDirection(action);
        horizontal = PhoneTaskEvidence.horizontal(action);
        before = screen.surfaceKey(target);
    }

    static boolean isScroll(String action) { return PhoneTaskEvidence.horizontal(action) || "scroll_up".equals(action) || "scroll_down".equals(action); }

    void onEvent(AccessibilityEvent event) {
        if (event.getWindowId() != window || !owner.equals(PhoneTaskSnapshot.value(event.getPackageName()))) return;
        AccessibilityNodeInfo candidate = event.getSource();
        if (candidate == null) return;
        try {
            if (!source.equals(candidate) || PhoneTaskSnapshot.protectedNode(candidate)) return;
            matchingEvent = true;
            firstVisible = event.getFromIndex();
            if (Build.VERSION.SDK_INT >= 28) {
                int delta = horizontal ? event.getScrollDeltaX() : event.getScrollDeltaY();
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
