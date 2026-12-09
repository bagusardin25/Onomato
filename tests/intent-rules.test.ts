import { describe, expect, it } from "vitest";
import { detectLimits, inferIntent } from "@/lib/analysis/intent-rules";

describe("Deterministic intent rules & limitation detection", () => {
  it("matches domain keywords to deterministic acoustic profiles", () => {
    const laser = inferIntent("Laser ricochet in a wet cave");
    expect(laser.ruleId).toBe("laser");
    expect(laser.target?.attackClass).toBe("transient");
    expect(laser.target?.spectralClass).toBe("bright");
    expect(laser.target?.characterClass).toBe("tonal");

    const step = inferIntent("Footstep on fresh snow");
    expect(step.ruleId).toBe("footstep");
    expect(step.target?.spectralClass).toBe("broadband");
    expect(step.target?.characterClass).toBe("percussive");

    const rain = inferIntent("Rain on a tin roof");
    expect(rain.ruleId).toBe("rain");
    expect(rain.target?.attackClass).toBe("medium");
    expect(rain.target?.characterClass).toBe("noisy");

    const chime = inferIntent("Sci-fi UI confirmation chime");
    expect(chime.ruleId).toBe("chime");
    expect(chime.target?.spectralClass).toBe("bright");

    // Regression: "blaster" must match laser (not explosion's \bblast\b)
    expect(inferIntent("Handheld plasma blaster shot").ruleId).toBe("laser");
    expect(inferIntent("Heavy leather boot stepping onto wet gravel").ruleId).toBe("footstep");
  });

  it("sets quiet and loop flags independently of target rules", () => {
    const pin = inferIntent("Complete silence, then a tiny pin drop");
    expect(pin.ruleId).toBe("pin_drop");
    expect(pin.quiet).toBe(true);
    expect(pin.loop).toBe(false);

    const drone = inferIntent("Seamless engine drone loop");
    expect(drone.ruleId).toBe("engine");
    expect(drone.loop).toBe(true);
  });

  it("falls back cleanly with null target when no keyword matches", () => {
    const purple = inferIntent("The sound of the color purple");
    expect(purple.ruleId).toBeNull();
    expect(purple.target).toBeNull();
  });

  it("detects fundamental procedural DSP limits honestly", () => {
    expect(detectLimits("A human voice clearly saying 'Hello world'")).toMatchObject({
      isLikelyLimit: true,
      kind: "speech",
    });
    expect(detectLimits("Solo Stradivarius violin playing Bach")).toMatchObject({
      isLikelyLimit: true,
      kind: "acoustic_instrument",
    });
    expect(detectLimits("Crowded coffee shop with 20 distinct conversations")).toMatchObject({
      isLikelyLimit: true,
      kind: "semantic_crowd",
    });
    expect(detectLimits("Wooden chess piece placed on a marble board")).toMatchObject({
      isLikelyLimit: false,
      kind: null,
    });
  });
});
