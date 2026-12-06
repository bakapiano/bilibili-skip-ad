import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONFIRMED_METRIC_POLICY,
  METRIC_POLICY,
  evaluate,
  evaluateConfirmed,
  evaluateRun,
} from "../metrics.js";

// Synthetic intervals compare arithmetic and eligibility policies, not model correctness.
const video = { bvid: "synthetic", duration: 100 };
const reference = {
  available: true,
  kind: "community",
  ranges: [{ start: 10, end: 20 }],
  preserve: [{ start: 20, end: 25 }],
};

test("confirmed ranges share legacy arithmetic without introducing a score", () => {
  const segments = [{ start: 10, end: 25, source: "thinking-review" }];
  const original = structuredClone(segments);
  const confirmed = evaluateConfirmed(video, segments, reference);
  const scored = evaluate(video, [{ start: 10, end: 25, confidence: 0.95 }], reference);
  for (const key of ["iou", "bodySkipRate", "adMissRate", "bodyPreserveOverlap"]) {
    assert.equal(confirmed[key], scored[key]);
  }
  assert.deepEqual(segments, original);
  assert.equal(confirmed.bodySkipSeconds, 5);
  assert.equal(confirmed.bodyPreserveOverlap, 5);
  assert.ok(confirmed.effective.every((s) => !Object.hasOwn(s, "confidence")));
  assert.throws(() => evaluateConfirmed(video, [{ start: 10, end: 25, confidence: 1 }], reference));
});

test("confirmed ranges preserve the 50 percent guard and expose raw overlap", () => {
  const evaluation = evaluateConfirmed(video, [{ start: 0, end: 50 }], reference);
  assert.equal(evaluation.protectedByCoverage, true);
  assert.deepEqual(evaluation.effective, []);
  assert.equal(evaluation.rawBodyPreserveOverlap, 5);
  assert.equal(evaluation.adMissRate, 1);
  assert.equal(evaluateConfirmed(video, [], reference).adMissRate, 1);
  assert.throws(() => evaluateConfirmed(video, [{ start: -1, end: 20 }], reference));
});

test("lab run evaluation dispatches by explicit policy and never scores failed rows as success", () => {
  const row = {
    status: "done",
    video,
    referenceSnapshot: reference,
    segments: [{ start: 10, end: 20 }],
  };
  const report = evaluateRun({
    metricPolicy: CONFIRMED_METRIC_POLICY,
    results: [row, { status: "error" }],
  });
  assert.equal(report.metrics.meanIou, 1);
  assert.equal(report.metrics.failed, 1);
  assert.equal(report.metrics.successful, 1);
  assert.throws(() => evaluateRun({ metricPolicy: METRIC_POLICY, results: [row] }));
  assert.throws(() =>
    evaluateRun({
      metricPolicy: { ...CONFIRMED_METRIC_POLICY, confidenceThreshold: 0.9 },
      results: [row],
    }),
  );
});
