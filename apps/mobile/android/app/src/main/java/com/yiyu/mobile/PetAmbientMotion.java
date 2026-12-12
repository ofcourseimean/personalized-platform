package com.yiyu.mobile;

/** Bounds ambient travel around the last manual placement without accumulating drift. */
final class PetAmbientMotion {
    private PetAmbientMotion() { }

    static PetGeometry.Placement destination(PetGeometry.Area area, int width, int height, PetGeometry.Placement anchor, int step, int radius) {
        int offset = switch (Math.floorMod(step, 4)) { case 0 -> radius; case 2 -> -radius; default -> 0; };
        int x = anchor.x, y = anchor.y;
        if ("left-edge".equals(anchor.pose) || "right-edge".equals(anchor.pose)) y += offset;
        else {
            x += offset;
            if ("float".equals(anchor.pose)) y -= Math.abs(offset) / 3;
        }
        return new PetGeometry.Placement(PetGeometry.clamp(x, area.left, area.right - width),
            PetGeometry.clamp(y, area.top, area.bottom - height), anchor.pose);
    }

    static boolean allowed(boolean trustedForeground, boolean interactive, boolean idle, boolean motion, boolean enabled, boolean attached, String pose, String style) {
        return trustedForeground && interactive && idle && motion && enabled && !attached && !"perch".equals(pose) && !"mark".equals(style);
    }
}
