package com.yiyu.mobile;

final class PetAmbientMotionCheck {
    private static void expect(boolean value, String scenario) { if (!value) throw new AssertionError(scenario); }

    public static void main(String[] args) {
        PetGeometry.Area area = new PetGeometry.Area(10, 24, 390, 720);
        PetGeometry.Placement anchor = new PetGeometry.Placement(310, 300, "right-edge");
        PetGeometry.Placement lower = PetAmbientMotion.destination(area, 80, 96, anchor, 0, 32);
        expect(lower.x == 310 && lower.y == 332, "walk along the parked edge");
        PetGeometry.Placement home = PetAmbientMotion.destination(area, 80, 96, anchor, 1, 32);
        expect(home.x == anchor.x && home.y == anchor.y, "return to manual placement");
        PetGeometry.Placement corner = new PetGeometry.Placement(11, 25, "float");
        PetGeometry.Placement clamped = PetAmbientMotion.destination(area, 80, 96, corner, 2, 32);
        expect(clamped.x == 10 && clamped.y == 24, "keep display cutouts and system bars clear");
        expect(PetAmbientMotion.allowed(true, true, true, true, true, false, "right-edge", "figurine"), "explicitly enabled idle figure");
        expect(!PetAmbientMotion.allowed(false, true, true, true, true, false, "float", "figurine"), "unknown foreground");
        expect(!PetAmbientMotion.allowed(true, false, true, true, true, false, "float", "figurine"), "lock or pointer contact");
        expect(!PetAmbientMotion.allowed(true, true, false, true, true, false, "float", "figurine"), "listening or doing a phone task");
        expect(!PetAmbientMotion.allowed(true, true, true, false, true, false, "float", "figurine"), "reduced motion");
        expect(!PetAmbientMotion.allowed(true, true, true, true, false, false, "float", "figurine"), "opt-in required");
        expect(!PetAmbientMotion.allowed(true, true, true, true, true, true, "perch", "figurine"), "widget attachment");
        System.out.println("Pet ambient motion passed 10 checks");
    }
}
