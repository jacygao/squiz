/**
 * The routing of a batch is asserted as a batch, not one finding at a time. The
 * failure this module exists to prevent is a finding that reaches neither
 * place, and a test that routes one finding at a time cannot see it.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { DiffParseError } from "./diff.ts";
import type { ChangeFinding, FileFinding, Finding, LineFinding } from "./finding.ts";
import {
  type DegradedRouting,
  type FileRouting,
  type InlineRouting,
  type MovedRouting,
  type Routed,
  routeFindings,
  type Routing,
  type UnplacedChangeRouting,
  type UnplacedRouting,
} from "./route.ts";

/**
 * `git diff` of one changed line in a hundred-line file, copied from a scratch
 * repository rather than written by hand.
 *
 * Line 88 is the only line the change touched. Lines 85 to 87 and 89 to 91 are
 * context, and every other line of the file is outside the diff altogether, so
 * the fixture carries an anchorable line and two ways of missing it.
 */
const cardDiff = `
diff --git a/src/ui/card.ts b/src/ui/card.ts
index d3d0cb2..6db135b 100644
--- a/src/ui/card.ts
+++ b/src/ui/card.ts
@@ -85,7 +85,7 @@
 // line 85
 // line 86
 // line 87
-// line 88
+// line 88 CHANGED
 // line 89
 // line 90
 // line 91
`.slice(1);

/**
 * `git diff` of a changed binary file, copied from a scratch repository too.
 *
 * git writes one line saying the two sides differ and no hunk at all, so the
 * file has no line anything can be anchored to and is still a file a thread can
 * hang on.
 */
const logoDiff = `
diff --git a/src/ui/logo.png b/src/ui/logo.png
index c06048b..2247581 100644
Binary files a/src/ui/logo.png and b/src/ui/logo.png differ
`.slice(1);

/**
 * `git diff` of an empty file the change added, copied from a scratch
 * repository too.
 *
 * git writes the mode and the index and stops, so the entry has no `+++` header
 * and no hunk, and the file still has a new side a thread can hang on.
 */
const placeholderDiff = `
diff --git a/src/ui/icons/.gitkeep b/src/ui/icons/.gitkeep
new file mode 100644
index 0000000..e69de29
`.slice(1);

// The same diff cut off inside its hunk, which is what one truncated in transit
// looks like: the header declares seven new lines and the body delivers four.
const cutOffDiff = cardDiff.split("\n").slice(0, 9).join("\n");

/** A finding scoped to a line, carrying its headline so a batch reads as names. */
function lineFinding(headline: string, file: string, line: number): LineFinding {
  return {
    scope: "line",
    file,
    line,
    severity: "high",
    headline,
    reasoning: ["The one point beneath the headline."],
    suggestedFix: "Do the other thing.",
  };
}

function fileFinding(headline: string, file: string): FileFinding {
  return {
    scope: "file",
    file,
    severity: "medium",
    headline,
    reasoning: ["The file as a whole, which no single line of it owns."],
    suggestedFix: "Split it.",
  };
}

function changeFinding(headline: string, file = "src/ui/card.ts"): ChangeFinding {
  return {
    scope: "change",
    file,
    severity: "medium",
    headline,
    reasoning: ["The change as a whole, which no single line owns."],
    suggestedFix: "Take the other approach.",
  };
}

const onAChangedLine = lineFinding("on a changed line", "src/ui/card.ts", 88);
const onAContextLine = lineFinding("on a context line", "src/ui/card.ts", 85);
const inAnUntouchedFile = lineFinding("in an untouched file", "src/sync/queue.ts", 134);
const aboutAChangedFile = fileFinding("about a changed file", "src/ui/card.ts");
const aboutAnUntouchedFile = fileFinding("about an untouched file", "src/sync/queue.ts");
const aboutTheChange = changeFinding("about the change as a whole");

function only(routed: Routed): Routing {
  assert.equal(routed.routings.length, 1, "one finding in must be one routing out");
  const [routing] = routed.routings;
  assert.ok(routing);
  return routing;
}

function inlineOnly(routed: Routed): InlineRouting {
  const routing = only(routed);
  assert.ok(routing.placement === "inline", `${routing.finding.headline} must route inline`);
  return routing;
}

function fileOnly(routed: Routed): FileRouting | DegradedRouting | MovedRouting {
  const routing = only(routed);
  assert.ok(routing.placement === "file", `${routing.finding.headline} must route to its file`);
  return routing;
}

function notedOnly(routed: Routed): UnplacedChangeRouting | UnplacedRouting {
  const routing = only(routed);
  assert.ok(routing.placement === "noted", `${routing.finding.headline} must be noted`);
  return routing;
}

function placements(routed: Routed): string[] {
  return routed.routings.map((routing) => routing.placement);
}

function headlines(routed: Routed): string[] {
  return routed.routings.map((routing) => routing.finding.headline);
}

test("a finding scoped to a line the change touched routes inline", () => {
  const routed = routeFindings([onAChangedLine], cardDiff);
  const routing = inlineOnly(routed);

  // The anchor is read off the finding without a cast, which is what the thread
  // is posted from.
  const anchored: LineFinding = routing.finding;
  assert.equal(anchored.file, "src/ui/card.ts");
  assert.equal(anchored.line, 88);
  assert.equal(routing.finding, onAChangedLine, "the finding routed is the finding handed in");
  assert.equal(routed.unreadableDiff, undefined, "the diff was read");
});

test("a finding scoped to a file the diff carries routes to that file", () => {
  const routing = fileOnly(routeFindings([aboutAChangedFile], cardDiff));

  // The path the thread hangs on is read off the finding without a cast.
  assert.equal(routing.finding.file, "src/ui/card.ts");
  assert.equal(routing.finding, aboutAChangedFile);
  assert.equal(routing.finding.scope, "file", "the reviewer's scope is not rewritten");
  assert.equal(
    routing.unplacedAnchor,
    undefined,
    "a finding the reviewer scoped to a file placed no line to fail to place",
  );
  assert.equal(
    Object.hasOwn(routing.finding, "line"),
    false,
    "routing must not give a finding scoped to a file a line",
  );
});

test("#913: a finding scoped to the change routes to the file it names, where the diff carries it", () => {
  const routing = fileOnly(routeFindings([aboutTheChange], cardDiff));

  assert.equal(routing.finding, aboutTheChange);
  assert.equal(routing.finding.scope, "change", "the reviewer's scope is not rewritten");
  assert.equal(routing.unplacedAnchor, undefined, "there was no line to fail to place");
  assert.equal(routing.namedFile, undefined, "the thread is on the file the finding named");
  assert.equal(Object.hasOwn(routing.finding, "line"), false, "routing must not give a finding scoped to the change a line");
});

test("#913: a finding scoped to the change whose file the diff does not carry routes to the diff's first file, naming the one it named", () => {
  const elsewhere = changeFinding("about the change, naming an untouched file", "src/sync/queue.ts");
  const routing = fileOnly(routeFindings([elsewhere], logoDiff + cardDiff));

  assert.equal(routing.finding.file, "src/ui/logo.png", "the thread is not on the first file the diff carries");
  assert.equal(routing.finding.scope, "change", "the reviewer's scope is not rewritten");
  assert.equal(routing.namedFile, "src/sync/queue.ts", "the file the reviewer named is lost");
  assert.equal(elsewhere.file, "src/sync/queue.ts", "the finding handed in was changed");
});

test("#913: a finding scoped to the change, on a diff that only deletes or renames files, routes to a file the diff names", () => {
  const deletion = "diff --git a/src/old.ts b/src/old.ts\ndeleted file mode 100644\nindex 814f4a4..0000000\n--- a/src/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n";
  const rename = "diff --git a/src/from.ts b/src/to.ts\nsimilarity index 100%\nrename from src/from.ts\nrename to src/to.ts\n";

  const deleted = fileOnly(routeFindings([changeFinding("about a deletion", "src/old.ts")], deletion));
  assert.deepEqual([deleted.finding.file, deleted.namedFile], ["src/old.ts", undefined]);
  const renamed = fileOnly(routeFindings([changeFinding("about a rename", "src/elsewhere.ts")], rename));
  assert.deepEqual([renamed.finding.file, renamed.namedFile], ["src/to.ts", "src/elsewhere.ts"]);
});

test("#913: a finding scoped to the change, on a diff that carries no file, is noted about the change as a whole", () => {
  const routing = notedOnly(routeFindings([aboutTheChange], ""));
  assert.equal(routing.finding, aboutTheChange);
  assert.equal(routing.unplacedAnchor, undefined, "a finding about the change as a whole is noted with no location");
});

/**
 * A thread is ruled on in every later round and a line in the summary is read
 * once, so the file is where a refused anchor goes. The comment hangs on the
 * file and carries the line in its text, which is the only thing left saying
 * where the defect is.
 */
test("a finding whose anchor is rejected routes to its file, carrying its `file:line`", () => {
  const routing = fileOnly(routeFindings([onAContextLine], cardDiff));

  assert.equal(
    routing.unplacedAnchor,
    "src/ui/card.ts:85",
    "a finding on a line the change did not add keeps its own file:line",
  );
  assert.equal(routing.finding, onAContextLine, "the finding itself is unchanged by routing");
  assert.equal(routing.finding.scope, "line", "the reviewer's scope is not rewritten");
});

/**
 * A binary file is a file the change touched, and the summary is where a
 * finding about one went while the diff read as carrying no such file.
 */
test("a finding about a binary file routes to that file rather than to the summary", () => {
  const aboutTheLogo = fileFinding("about a changed binary file", "src/ui/logo.png");
  const routing = fileOnly(routeFindings([aboutTheLogo], logoDiff));
  assert.equal(routing.finding, aboutTheLogo);
  assert.equal(routing.unplacedAnchor, undefined);

  // A binary file has no line to anchor to, so a finding naming one hangs on
  // the file and carries the line in its text.
  const onALineOfTheLogo = lineFinding("on a line of a binary file", "src/ui/logo.png", 1);
  const degraded = fileOnly(routeFindings([onALineOfTheLogo], logoDiff));
  assert.equal(degraded.unplacedAnchor, "src/ui/logo.png:1");
});

test("a finding about an empty file the change added routes to that file", () => {
  const aboutThePlaceholder = fileFinding("about an added placeholder", "src/ui/icons/.gitkeep");
  const routing = fileOnly(routeFindings([aboutThePlaceholder], placeholderDiff));
  assert.equal(routing.finding, aboutThePlaceholder);
  assert.equal(routing.unplacedAnchor, undefined);
});

/**
 * A note naming no location is one a person cannot act on, and the
 * summary's Notes records exactly the location this carries.
 */
test("a finding the diff carries no file for is noted, carrying its location", () => {
  const line = notedOnly(routeFindings([inAnUntouchedFile], cardDiff));
  assert.equal(line.unplacedAnchor, "src/sync/queue.ts:134");
  assert.equal(line.finding, inAnUntouchedFile);

  const file = notedOnly(routeFindings([aboutAnUntouchedFile], cardDiff));
  assert.equal(
    file.unplacedAnchor,
    "src/sync/queue.ts",
    "a finding scoped to a file names the file alone, having no line to name",
  );
  assert.equal(file.finding, aboutAnUntouchedFile);
});

/**
 * A finding that routes nowhere leaves nothing on the pull request, which is
 * the whole record of a review. A round that reported nothing then looks
 * exactly like a round that found nothing.
 */
test("no finding is dropped: the count out is the count in", () => {
  const findings: readonly Finding[] = [
    onAChangedLine,
    aboutTheChange,
    onAContextLine,
    inAnUntouchedFile,
    aboutAChangedFile,
    aboutAnUntouchedFile,
    lineFinding("on the same changed line again", "src/ui/card.ts", 88),
  ];
  const routed = routeFindings(findings, cardDiff);

  assert.equal(routed.routings.length, findings.length, "every finding must route somewhere");
  assert.deepEqual(placements(routed), [
    "inline",
    "file",
    "file",
    "noted",
    "file",
    "noted",
    "inline",
  ]);
  assert.deepEqual(
    routed.routings.map((routing) => routing.finding),
    findings,
    "each routing must carry the finding it was handed, and no substitute",
  );
});

/** `finding`, marked as there before the change. */
function predating<T extends Finding>(finding: T): T {
  return { ...finding, preExisting: true };
}

test("#763: a finding marked as there before the change routes to the summary with its location, whatever its scope and wherever it is", () => {
  const findings: readonly Finding[] = [
    predating(onAContextLine),
    predating(inAnUntouchedFile),
    predating(aboutAChangedFile),
    predating(aboutAnUntouchedFile),
    predating(aboutTheChange),
  ];
  const routed = routeFindings(findings, cardDiff);

  assert.deepEqual(
    routed.routings.map((routing) => [routing.placement, routing.placement === "pre-existing" ? routing.location : null]),
    [
      ["pre-existing", "src/ui/card.ts:85"],
      ["pre-existing", "src/sync/queue.ts:134"],
      ["pre-existing", "src/ui/card.ts"],
      ["pre-existing", "src/sync/queue.ts"],
      ["pre-existing", undefined],
    ],
  );
  assert.deepEqual(routed.routings.map((routing) => routing.finding), findings);
});

test("#763: a finding marked as there before the change, on a line the change added, is the change's own and routes inline without the mark", () => {
  const routing = inlineOnly(routeFindings([predating(onAChangedLine)], cardDiff));

  assert.deepEqual(routing.finding, onAChangedLine);
});

test("#763: an unreadable diff leaves a finding marked as there before the change in the summary, rather than in Notes", () => {
  const routed = routeFindings([predating(onAChangedLine), onAContextLine], cutOffDiff);

  assert.deepEqual(placements(routed), ["pre-existing", "noted"]);
});

test("an empty batch routes to an empty batch rather than to nothing", () => {
  const routed = routeFindings([], cardDiff);
  assert.deepEqual(routed.routings, []);
  assert.equal(routed.unreadableDiff, undefined);
});

/**
 * A diff that cannot be read and an anchor that was read and rejected are
 * different facts. If both were noted and said nothing, one malformed diff
 * would demote a whole round into the summary and the round would still look
 * healthy.
 */
test("an unreadable diff notes every finding and is reported as such", () => {
  const findings: readonly Finding[] = [
    onAChangedLine,
    aboutTheChange,
    onAContextLine,
    aboutAChangedFile,
  ];
  const routed = routeFindings(findings, cutOffDiff);

  assert.equal(routed.routings.length, findings.length, "an unreadable diff drops no finding");
  assert.deepEqual(
    placements(routed),
    ["noted", "noted", "noted", "noted"],
    "a diff that could not be read is no evidence that GitHub would take the file",
  );
  assert.ok(
    routed.unreadableDiff instanceof DiffParseError,
    `the diff failure must be reported, and was ${String(routed.unreadableDiff)}`,
  );
  assert.match(
    routed.unreadableDiff.message,
    /inside a hunk/,
    "the report must name what could not be read, so that a person can act on it",
  );
});

test("a diff that was read and carried no file is not an unreadable diff", () => {
  const rejected = routeFindings([inAnUntouchedFile], cardDiff);
  const unreadable = routeFindings([inAnUntouchedFile], cutOffDiff);

  assert.deepEqual(placements(rejected), placements(unreadable), "both are noted");
  assert.equal(
    rejected.unreadableDiff,
    undefined,
    "a diff that was read must not be reported as one that could not be",
  );
  assert.ok(unreadable.unreadableDiff !== undefined);
});

test("a finding noted by an unreadable diff still carries its location", () => {
  assert.equal(
    notedOnly(routeFindings([onAChangedLine], cutOffDiff)).unplacedAnchor,
    "src/ui/card.ts:88",
  );
  assert.equal(
    notedOnly(routeFindings([aboutAChangedFile], cutOffDiff)).unplacedAnchor,
    "src/ui/card.ts",
  );
});

/**
 * `orderBySeverity` in `finding.ts` decides the order findings are reported in.
 * A router that grouped the inline findings ahead of the noted ones would
 * hand the summary an order nobody chose.
 */
test("the order the findings arrived in is the order they are routed in", () => {
  const findings: readonly Finding[] = [
    changeFinding("first"),
    onAChangedLine,
    changeFinding("third"),
    onAContextLine,
    lineFinding("fifth", "src/ui/card.ts", 88),
  ];
  const routed = routeFindings(findings, cardDiff);

  assert.deepEqual(headlines(routed), [
    "first",
    "on a changed line",
    "third",
    "on a context line",
    "fifth",
  ]);
  assert.deepEqual(placements(routed), ["file", "inline", "file", "file", "inline"]);
});

test("routing leaves the findings and the array it was handed as they were", () => {
  const findings = [onAChangedLine, aboutAChangedFile, aboutTheChange];
  const before = structuredClone(findings);
  routeFindings(findings, cardDiff);
  assert.deepEqual(findings, before);
});

// Nothing routed may throw: a throw escaping here loses every finding of the
// round, which the pull request would then hold no record of.

test("a diff that is not a diff at all is reported rather than thrown", () => {
  const routed = routeFindings([onAChangedLine], "the reviewer wrote prose here\n");
  assert.deepEqual(placements(routed), ["noted"]);
  assert.ok(routed.unreadableDiff instanceof DiffParseError);
});

test("an empty diff is a diff with no changes, not one that could not be read", () => {
  const routed = routeFindings([onAChangedLine, aboutAChangedFile, aboutTheChange], "");
  assert.deepEqual(placements(routed), ["noted", "noted", "noted"]);
  assert.equal(routed.unreadableDiff, undefined, "a change touching nothing is readable");
});

test("a parser that throws something other than a parse error takes no finding down", () => {
  // The catch is not narrowed to `DiffParseError`. A value that is not a string
  // reaches `split` and throws a `TypeError`, which must be reported the same
  // way rather than escaping.
  const routed = routeFindings([onAChangedLine], undefined as unknown as string);
  assert.deepEqual(placements(routed), ["noted"]);
  assert.ok(routed.unreadableDiff instanceof TypeError);
});

test("a parser that throws a value that is not an error is reported as one", () => {
  // JavaScript permits throwing anything, and a caller reading `.message` off a
  // thrown string would report the failure as `undefined`.
  const hostile = {
    split(): string[] {
      throw "not an Error";
    },
  } as unknown as string;
  const routed = routeFindings([aboutTheChange], hostile);

  assert.deepEqual(placements(routed), ["noted"]);
  assert.ok(routed.unreadableDiff instanceof DiffParseError);
  assert.match(routed.unreadableDiff.message, /not an Error/);
});

// The illegal shapes below are checked by `npm run typecheck`, not by this run:
// `@ts-expect-error` is a compile-time assertion, and a shape that becomes
// legal fails the check as an unused directive.

test("the type refuses a noted routing that places a finding scoped to the change", () => {
  const built = {
    placement: "noted" as const,
    finding: aboutTheChange,
    unplacedAnchor: "src/ui/card.ts:88",
  };
  // @ts-expect-error a finding scoped to the change has no anchor to have failed to place
  const widened: Routing = built;
  assert.equal(widened.placement, "noted");
});

test("the type refuses a rejected anchor that reports no location", () => {
  // @ts-expect-error a finding noted off a rejected anchor carries its location
  const missing: UnplacedRouting = { placement: "noted", finding: onAContextLine };
  assert.equal(missing.placement, "noted");
});

test("the type refuses an inline routing of a finding scoped to the change", () => {
  // @ts-expect-error only a finding naming a file and a line can be anchored to one
  const anchored: InlineRouting = { placement: "inline", finding: aboutTheChange };
  assert.equal(anchored.placement, "inline");
});

test("the type refuses a finding scoped to a file moved off the file it names", () => {
  // @ts-expect-error only a finding scoped to the change is moved to another file
  const moved: MovedRouting = { placement: "file", finding: aboutAChangedFile, namedFile: "src/sync/queue.ts" };
  assert.equal(moved.placement, "file");
});

test("the type refuses a finding sent to its file without the line it names", () => {
  // @ts-expect-error the file thread's text is the only thing left naming the line
  const silent: DegradedRouting = { placement: "file", finding: onAContextLine };
  assert.equal(silent.placement, "file");
});

test("the type refuses a location on a finding the reviewer scoped to its file", () => {
  const built = {
    placement: "file" as const,
    finding: aboutAChangedFile,
    unplacedAnchor: "src/ui/card.ts",
  };
  // @ts-expect-error a finding scoped to a file placed no line to have failed to place
  const widened: Routing = built;
  assert.equal(widened.placement, "file");
});
