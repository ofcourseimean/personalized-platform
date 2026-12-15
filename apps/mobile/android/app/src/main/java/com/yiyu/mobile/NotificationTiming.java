package com.yiyu.mobile;

record NotificationTiming(long at, long listenerMs, long prepareMs, long requestMs, boolean stored) {
    static NotificationTiming sample(long posted, long at, long started, long request, long finished, boolean stored) {
        // Android supplies wall time for the system post. Measure both local
        // stages with elapsedRealtime so a clock sync cannot change the result.
        long listener = posted > 0 && posted <= at ? at - posted : -1;
        return new NotificationTiming(at, listener, request - started, finished - request, stored);
    }
}
