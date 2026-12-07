/**
 * The hold must agree with the API's arithmetic to the cent
 * (https://developer.hooper.gg/billing), or the number the UI shows before a
 * submit is a lie.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOLD_SECONDS,
  costCentsFor,
  estimateSecondsFromBytes,
  estimatedSecondsFor,
  formatCents,
  formatClock,
  measuredReserveSeconds,
  multipliersFrom,
  quoteHold,
  rateFor,
  regionFeeCents,
  roundHalfEven,
  uploadHoldSeconds,
} from "../lib/hooper/cost";

const RATE = 500; // $5.00/hour, in cents

describe("costCentsFor", () => {
  it("rounds up to the cent, never down", () => {
    // 5412s × 500 / 3600 = 751.67 → 752
    expect(costCentsFor(5412, RATE)).toBe(752);
  });

  it("never charges 0 for a non-zero duration", () => {
    expect(costCentsFor(1, RATE)).toBe(1);
  });

  it("charges 0 for 0", () => {
    expect(costCentsFor(0, RATE)).toBe(0);
  });

  it("prices an exact hour exactly", () => {
    expect(costCentsFor(3600, RATE)).toBe(500);
  });

  it("prices the 2-hour default at $10.00", () => {
    expect(costCentsFor(DEFAULT_HOLD_SECONDS, RATE)).toBe(1000);
  });

  it("treats negative input as zero", () => {
    expect(costCentsFor(-10, RATE)).toBe(0);
  });
});

describe("estimateSecondsFromBytes", () => {
  it("assumes 4 Mbps", () => {
    // 734003200 bytes (700 MiB) × 8 / 4e6 = 1468.0064 → 1469
    expect(estimateSecondsFromBytes(734_003_200)).toBe(1469);
  });

  it("returns 0 when the size is unknown", () => {
    expect(estimateSecondsFromBytes(null)).toBe(0);
    expect(estimateSecondsFromBytes(0)).toBe(0);
  });
});

describe("uploadHoldSeconds — a stated length only lowers the size estimate", () => {
  const GB = 1_000_000_000;

  it("uses the 4 Mbps size estimate without a stated length", () => {
    expect(uploadHoldSeconds(734_003_200)).toBe(1469);
    expect(uploadHoldSeconds(734_003_200, null)).toBe(1469);
  });

  it("holds a high-bitrate phone video at its stated length", () => {
    // 3 GB at 12 Mbps is 2,000 s long; the size estimate alone would hold 6,000 s.
    expect(uploadHoldSeconds(3 * GB, 2000)).toBe(2000);
  });

  it("never holds more than the size estimate", () => {
    expect(uploadHoldSeconds(734_003_200, 9_999)).toBe(1469);
  });

  it("never drops below the file's size at 50 Mbps, since the uploader writes the header", () => {
    // 3 GB at 50 Mbps is 480 s; a header claiming 10 s can't take the hold under that.
    expect(uploadHoldSeconds(3 * GB, 10)).toBe(480);
  });

  it("rounds a fractional stated length up", () => {
    expect(uploadHoldSeconds(3 * GB, 1999.2)).toBe(2000);
  });
});

describe("estimatedSecondsFor — what a submit estimates before the cap", () => {
  it("estimates an upload from its size", () => {
    expect(estimatedSecondsFor([{ kind: "upload", sizeBytes: 734_003_200 }])).toEqual({
      seconds: 1469,
      basis: "upload",
    });
  });

  it("holds 2 hours for a URL or Veo source", () => {
    expect(estimatedSecondsFor([{ kind: "link" }])).toEqual({ seconds: DEFAULT_HOLD_SECONDS, basis: "default" });
  });

  it("holds 2 hours when nothing is known yet", () => {
    expect(estimatedSecondsFor([])).toEqual({ seconds: DEFAULT_HOLD_SECONDS, basis: "default" });
  });

  it("adds the uploads of a parts session together", () => {
    expect(
      estimatedSecondsFor([
        { kind: "upload", sizeBytes: 734_003_200 },
        { kind: "upload", sizeBytes: 734_003_200 },
      ]),
    ).toEqual({ seconds: 2938, basis: "upload" });
  });

  it("adds the 2-hour default once, however many parts are links", () => {
    expect(
      estimatedSecondsFor([{ kind: "upload", sizeBytes: 734_003_200 }, { kind: "link" }, { kind: "link" }]),
    ).toEqual({ seconds: 1469 + DEFAULT_HOLD_SECONDS, basis: "mixed" });
  });
});

describe("rateFor — the session's per-hour rate", () => {
  it("is the base rate at 1080p and 30 fps", () => {
    expect(rateFor({ baseCentsPerHour: 720 })).toBe(720);
  });

  it("multiplies for fps 60 and for a source above 1080p", () => {
    expect(rateFor({ baseCentsPerHour: 720, fps: 60 })).toBe(900);
    expect(rateFor({ baseCentsPerHour: 720, above1080p: true })).toBe(1080);
    expect(rateFor({ baseCentsPerHour: 720, fps: 60, above1080p: true })).toBe(1080);
  });

  it("adds the region fee flat, after the multiple", () => {
    expect(rateFor({ baseCentsPerHour: 720, fps: 60, regionFeeCentsPerHour: 34 })).toBe(934);
  });

  it("rounds half to even, as the API does", () => {
    expect(rateFor({ baseCentsPerHour: 3, above1080p: true })).toBe(4); // 4.5 → 4
    expect(rateFor({ baseCentsPerHour: 5, above1080p: true })).toBe(8); // 7.5 → 8
  });

  it("uses the multiples read from /v1/pricing", () => {
    const multipliers = multipliersFrom({
      rates: [{ resolution: "1080p", fps: 60, multiplier: 2, rate_cents_per_hour: 1440, rate_usd_per_second: "0.004" }],
    });
    expect(rateFor({ baseCentsPerHour: 720, fps: 60, multipliers })).toBe(1440);
    // Tiers the response didn't list keep their default.
    expect(rateFor({ baseCentsPerHour: 720, above1080p: true, multipliers })).toBe(1080);
  });
});

describe("roundHalfEven", () => {
  it("rounds halves to the even neighbour and everything else normally", () => {
    expect(roundHalfEven(0.5)).toBe(0);
    expect(roundHalfEven(1.5)).toBe(2);
    expect(roundHalfEven(2.5)).toBe(2);
    expect(roundHalfEven(2.4)).toBe(2);
    expect(roundHalfEven(2.6)).toBe(3);
  });
});

describe("regionFeeCents — the fee's share of a cost", () => {
  it("is the cost minus the same seconds without the fee", () => {
    // 5,412 s at 754¢/h = 1134¢; at 720¢/h = 1083¢ → 51¢ of it is the fee.
    expect(costCentsFor(5412, 754)).toBe(1134);
    expect(regionFeeCents(5412, 754, 34)).toBe(51);
  });

  it("is 0 without a region", () => {
    expect(regionFeeCents(5412, 720, 0)).toBe(0);
  });
});

describe("quoteHold — the estimate, capped at the balance", () => {
  it("holds the estimate when the balance covers it", () => {
    expect(quoteHold({ estimatedSeconds: 7200, rateCentsPerHour: RATE, availableCents: 50_000 })).toEqual({
      ok: true,
      seconds: 7200,
      cents: 1000,
      capped: false,
    });
  });

  it("caps a 2-hour hold at a $10.00 balance on a $5.40/h rate", () => {
    // The server's own boundary: 6,666 s costs exactly 1000¢ at 540¢/h; 6,667 s costs 1001¢.
    expect(costCentsFor(6666, 540)).toBe(1000);
    expect(costCentsFor(6667, 540)).toBe(1001);
    expect(quoteHold({ estimatedSeconds: 7200, rateCentsPerHour: 540, availableCents: 1000 })).toEqual({
      ok: true,
      seconds: 6666,
      cents: 1000,
      capped: true,
    });
  });

  it("holds a single second on a single cent", () => {
    expect(quoteHold({ estimatedSeconds: 7200, rateCentsPerHour: RATE, availableCents: 1 })).toMatchObject({
      ok: true,
      seconds: 7,
      cents: 1,
      capped: true,
    });
  });

  it("refuses only an empty balance, with the full estimate as needed_cents", () => {
    expect(quoteHold({ estimatedSeconds: 7200, rateCentsPerHour: RATE, availableCents: 0 })).toEqual({
      ok: false,
      neededCents: 1000,
      availableCents: 0,
    });
  });

  it("refuses a negative balance (more held than owned)", () => {
    expect(quoteHold({ estimatedSeconds: 60, rateCentsPerHour: RATE, availableCents: -250 })).toMatchObject({
      ok: false,
      availableCents: -250,
    });
  });
});

describe("measuredReserveSeconds — what the measure step reserves", () => {
  it("is the probed length rounded up, plus one second", () => {
    expect(measuredReserveSeconds(5411.2, false)).toBe(5413);
  });

  it("adds the 5-second cover only when there is one", () => {
    expect(measuredReserveSeconds(5411.2, true)).toBe(5418);
  });
});

describe("formatClock", () => {
  it("formats minutes and hours", () => {
    expect(formatClock(412.5)).toBe("6:52");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(null)).toBe("—");
  });
});

describe("formatCents", () => {
  it("formats whole and fractional dollars", () => {
    expect(formatCents(752)).toBe("$7.52");
    expect(formatCents(50_000)).toBe("$500.00");
    expect(formatCents(0)).toBe("$0.00");
  });

  it("formats a negative (a revoke)", () => {
    expect(formatCents(-500)).toBe("-$5.00");
  });

  it("renders an absent value as a dash", () => {
    expect(formatCents(null)).toBe("—");
  });
});
