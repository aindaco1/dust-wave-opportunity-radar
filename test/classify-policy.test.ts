import { describe, expect, it, vi } from "vitest";
import {
  buildEvidencePacket,
  buildManualReviewClassification,
  classifyMessage,
  enforceClassificationPolicy,
  mapRecoveryClassification,
  parseClassificationResponse,
  parseRecoveryClassification
} from "../src/ai/classify";
import type { Classification } from "../src/types";
import { parsedMessage, runtimeConfig } from "./support/fixtures";

describe("classification policy", () => {
  it.each([
    ["Just Announced: Field Arts 2027", "Field Arts 2027"],
    ["JUST ANNOUNCED : PUB: RFP 2-D artwork", "RFP 2-D artwork"],
    ["Justification for Notion: New Artist Prize", "New Artist Prize"],
    ["Just in: Color Study — Juried Exhibition", "Color Study — Juried Exhibition"],
    ["Evaluate 12th Annual Student Exhibition", "12th Annual Student Exhibition"],
    ["Possibility of Lake Studio Residency — Fall 2027", "Lake Studio Residency — Fall 2027"],
    ["Possibility of Night & Day: An Exhibition of Prints", "Night & Day: An Exhibition of Prints"],
    ["Just in: Evaluate 21st Annual Film Festival", "21st Annual Film Festival"],
    ["Evaluate This: Film Festival", "Evaluate This: Film Festival"],
    ["Possibility of Rain", "Possibility of Rain"],
    ["The Possibility of Rain: An Exhibition", "The Possibility of Rain: An Exhibition"],
    ["Possibility of Change 2027", "Possibility of Change 2027"],
    ["Pub: ", "Pub: "],
    ["The Pub: Live Cinema", "The Pub: Live Cinema"],
    ["New Work: Call for Artists", "New Work: Call for Artists"]
  ])("keeps the official portion of %s", (title, expected) => {
    const item = baseClassification({ title });
    const result = enforceClassificationPolicy(item, 0.82);
    expect(result.title).toBe(expected);
    expect(enforceClassificationPolicy(result, 0.82).title).toBe(expected);
    expect(item.title).toBe(title);
  });

  it("prefers one corroborated series name over a generic open call", () => {
    const title = "Everyone Welcome: Open Call for Short Films";
    const series = "ABC PRESENTS: FILM NIGHTS";
    const input = baseClassification({
      title, summary: "Apply for the " + series + " series.", bodyMarkdown: series + " showcases short films."
    });
    const pick = (change: Partial<Classification>) => enforceClassificationPolicy({ ...input, ...change }, 0.82).title;
    expect(pick({})).toBe(series);
    expect(pick({ summary: "An unrelated event" })).toBe(title);
    expect(pick({ bodyMarkdown: input.bodyMarkdown + " DEF PRESENTS: OTHER FILMS series" })).toBe(title);
    expect(pick({ title: title + " 2027" })).toBe(title + " 2027");
    expect(pick({ decision: "digest" })).toBe(title);
  });

  it("holds low-confidence calls in the digest", () => {
    const result = enforceClassificationPolicy(baseClassification({ confidence: 0.7 }), 0.82);
    expect(result.decision).toBe("digest");
    expect(result.digestCategory).toBe("Possible Opportunities");
  });

  it("rejects only when all three target states are explicitly excluded", () => {
    const result = enforceClassificationPolicy(
      baseClassification({
        eligibleStates: [], explicitlyExcludedStates: ["New Mexico", "Illinois", "Pennsylvania"]
      }),
      0.82
    );
    expect(result.decision).toBe("ignore");
  });

  it("ignores a possible call when every target state is explicitly excluded", () => {
    const possibleCall = baseClassification({
      decision: "digest", confidence: 0.7, digestCategory: "Possible Opportunities", eligibleStates: [],
      explicitlyExcludedStates: ["New Mexico", "Illinois", "Pennsylvania"]
    });
    expect(enforceClassificationPolicy(possibleCall, 0.82)).toMatchObject({ decision: "ignore", digestCategory: null });
    expect(enforceClassificationPolicy({ ...possibleCall, explicitlyExcludedStates: ["New Mexico", "Illinois"] }, 0.82))
      .toMatchObject({ decision: "digest", digestCategory: "Possible Opportunities" });
    expect(enforceClassificationPolicy({ ...possibleCall, digestCategory: "Industry News" }, 0.82))
      .toMatchObject({ decision: "digest", digestCategory: "Industry News" });
  });

  it("keeps a call when at least one target state remains eligible", () => {
    const result = enforceClassificationPolicy(
      baseClassification({ explicitlyExcludedStates: ["Pennsylvania"] }),
      0.82
    );
    expect(result.decision).toBe("notion");
  });

  it("demotes a call without an official source URL", () => {
    const result = enforceClassificationPolicy(baseClassification({ primaryUrl: null }), 0.82);
    expect(result).toMatchObject({ decision: "digest", digestCategory: "Possible Opportunities", primaryUrl: null });
  });

  it("canonicalizes links and retains only known tags case-insensitively", () => {
    const result = enforceClassificationPolicy(baseClassification({
      primaryUrl: "https://www.Example.org/grant/?utm_source=email#top",
      applicationUrl: "https://EXAMPLE.org/apply/?ref=newsletter",
      tags: ["film", "PHOTOGRAPHY", "Not in the database", "Film"]
    }), 0.82);
    expect(result.primaryUrl).toBe("https://example.org/grant");
    expect(result.applicationUrl).toBe("https://example.org/apply");
    expect(result.tags).toEqual(["Film", "Photography"]);
  });
});

describe("Workers AI classification response parsing", () => {
  it("parses Chat Completions content", () => {
    const expected = baseClassification();
    const result = parseClassificationResponse({
      choices: [{ message: { content: JSON.stringify(expected) } }]
    });
    expect(result).toEqual(expected);
  });

  it("unwraps the Workers AI JSON response envelope", () => {
    const expected = baseClassification();
    const result = parseClassificationResponse({
      choices: [{ message: { content: JSON.stringify({ response: expected }) } }]
    });
    expect(result).toEqual(expected);
  });

  it("parses legacy binding response strings", () => {
    const expected = baseClassification();
    expect(parseClassificationResponse({ response: JSON.stringify(expected) })).toEqual(expected);
  });

  it("parses fenced JSON and output_text envelopes", () => {
    const expected = baseClassification();
    expect(parseClassificationResponse({ output_text: `\`\`\`json\n${JSON.stringify(expected)}\n\`\`\`` })).toEqual(expected);
  });

  it("rejects empty, invalid, and excessively nested content", () => {
    expect(() => parseClassificationResponse({ response: "" })).toThrow("empty classification content");
    expect(() => parseClassificationResponse({ decision: "notion" })).toThrow("invalid classification");
    const nested = { response: { response: { response: { response: { response: { response: { response: {} } } } } } } };
    expect(() => parseClassificationResponse(nested)).toThrow("nested too deeply");
  });

  it("parses the recovery schema independently", () => {
    expect(parseRecoveryClassification({ response: JSON.stringify({
      decision: "digest",
      confidence: 0.8,
      title: "Film workshop",
      organization: null,
      summary: "A practical workshop.",
      primaryUrl: null,
      digestCategory: "Workshops & Training",
      rationale: "Relevant training."
    }) })).toMatchObject({ decision: "digest", title: "Film workshop" });
  });
});

describe("Workers AI execution", () => {
  it("requests the supporting facts and rationale before the model chooses a route", async () => {
    const run = vi.fn().mockResolvedValue(baseClassification());
    await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage(), []);
    const schema = run.mock.calls[0]![1].response_format.json_schema;
    const fields = Object.keys(schema.properties);
    for (const evidence of ["primaryUrl", "dueDate", "explicitlyExcludedStates", "isLoanOffer", "evidence", "rationale"]) {
      expect(schema.required).toContain(evidence);
      expect(fields.indexOf(evidence)).toBeLessThan(fields.indexOf("decision"));
    }
  });

  it.each(["notion", "digest"] as const)("keeps an unsubstantiated all-states exclusion in review for %s", async (decision) => {
    const run = vi.fn().mockResolvedValue({
      ...baseClassification({ decision, digestCategory: "Possible Opportunities", eligibleStates: [],
        explicitlyExcludedStates: ["New Mexico", "Illinois", "Pennsylvania"],
        evidence: ["An arts residency is accepting proposals."] }),
      applicantLocationEvidence: "Only California residents may apply."
    });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({
      text: "An arts residency is accepting proposals. Check the organizer for eligibility details."
    }), []);
    expect(result).toMatchObject({ decision: "digest", digestCategory: "Possible Opportunities", explicitlyExcludedStates: [] });
  });

  it("holds conflicting eligibility states for review even when the source quote matches", async () => {
    const rule = "Artists living in Illinois can apply.";
    const run = vi.fn().mockResolvedValue({ ...baseClassification({
      eligibleStates: ["Illinois"], explicitlyExcludedStates: ["New Mexico", "Illinois", "Pennsylvania"]
    }), applicantLocationEvidence: rule });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({ text: rule }), []);
    expect(result).toMatchObject({ decision: "digest", digestCategory: "Possible Opportunities" });
  });

  it("uses an official page's quoted residency restriction to exclude a call", async () => {
    const restriction = "Only California residents may apply.";
    const run = vi.fn().mockResolvedValue({
      ...baseClassification({ decision: "digest", digestCategory: "Possible Opportunities", eligibleStates: [],
        explicitlyExcludedStates: ["New Mexico", "Illinois", "Pennsylvania"] }),
      applicantLocationEvidence: restriction
    });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage(), [{
      requestedUrl: "https://example.org/rules", finalUrl: "https://example.org/rules", title: "Rules", text: restriction
    }]);
    expect(result).toMatchObject({ decision: "ignore", digestCategory: null });
  });

  it.each(["notion", "digest", "ignore"] as const)("excludes a recognized loan offer despite a low-confidence %s decision", async (decision) => {
    const run = vi.fn().mockResolvedValue({ ...baseClassification({
      decision, confidence: 0.4, title: "Stripe Capital financing offer", digestCategory: "Possible Opportunities"
    }), isLoanOffer: true });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({
      text: "Synthetic Stripe Capital offer: borrow $20,000 and repay it plus a fixed fee from future sales."
    }), []);
    expect(result).toMatchObject({ decision: "ignore", digestCategory: null });
    expect(result.rationale).toContain("Loan offers");
    expect(result).not.toHaveProperty("isLoanOffer");
    expect(run).toHaveBeenCalledOnce();
  });

  it.each(["call", "digest"] as const)("does not recover a recognized loan offer into a %s", async (decision) => {
    const run = vi.fn().mockResolvedValueOnce({ response: "not-json" }).mockResolvedValueOnce({
      decision, confidence: 0.6, isLoanOffer: true, title: "Creative studio cash advance",
      organization: "Example Lender", summary: "Repay the advance from future sales.",
      primaryUrl: "https://example.org/advance", digestCategory: "Possible Opportunities", rationale: "An offer of capital."
    });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage(), []);
    expect(result).toMatchObject({ decision: "ignore", digestCategory: null });
    expect(result.rationale).toContain("Loan offers");
    expect(result).not.toHaveProperty("isLoanOffer");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([
    { decision: "notion", text: "This is a grant, not a loan. No repayment is required." },
    { decision: "notion", text: "Apply for an equity investment in exchange for an ownership share, not debt." },
    { decision: "digest", text: "A workshop explains how filmmakers can compare loans and grants. No loan is offered." }
  ] as const)("preserves non-loan opportunities: $text", async ({ decision, text }) => {
    const run = vi.fn().mockResolvedValue({ ...baseClassification({ decision }), isLoanOffer: false });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({ text }), []);
    expect(result.decision).toBe(decision);
    expect(result).not.toHaveProperty("isLoanOffer");
  });

  it("clears a hallucinated opening date when only processing metadata contains it", async () => {
    const run = vi.fn().mockResolvedValue({ ...baseClassification({ applicationOpenStart: "2026-09-23" }),
      applicationOpenStartEvidence: "Batch date: 2026-09-23" });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({
      asOfDate: "2026-09-23", text: "Applications are open. The final deadline is October 1, 2026."
    }), []);
    expect(result.applicationOpenStart).toBeNull();
    expect(result.applicationOpenEnd).toBe("2026-10-01");
  });

  it("retains an explicitly quoted opening date even when it equals the batch date", async () => {
    const run = vi.fn().mockResolvedValue({ ...baseClassification({ applicationOpenStart: "2026-09-23" }),
      applicationOpenStartEvidence: "Applications open September 23, 2026." });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({
      asOfDate: "2026-09-23", text: "Applications open\nSeptember 23, 2026. Apply by October 1, 2026."
    }), []);
    expect(result.applicationOpenStart).toBe("2026-09-23");
    expect(result).not.toHaveProperty("applicationOpenStartEvidence");
  });

  it("accepts opening-date evidence from attachments and fetched official pages", async () => {
    const quote = "Applications open September 1, 2026.";
    for (const fromPage of [false, true]) {
      const run = vi.fn().mockResolvedValue({ ...baseClassification(), applicationOpenStartEvidence: quote });
      const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({
        attachments: fromPage ? [] : [{ filename: "rules.txt", mimeType: "text/plain", size: 40, text: quote }]
      }), fromPage ? [{ requestedUrl: "https://example.org/grant", finalUrl: "https://example.org/grant", text: quote }] : []);
      expect(result.applicationOpenStart).toBe("2026-09-01");
    }
  });

  it("recovers an uncertain ignore decision as a possible call without an official URL", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce(baseClassification({ decision: "ignore", confidence: 0, primaryUrl: null }))
      .mockResolvedValueOnce({ decision: "call", confidence: 0.7, title: "Unverified film fellowship", organization: null,
        summary: "A possible mentoring fellowship whose official link is missing.", primaryUrl: null,
        digestCategory: null, rationale: "Relevant possible call with incomplete evidence." });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({
      text: "A film fellowship is mentioned, but no official application link is provided.", urls: []
    }), []);
    expect(result).toMatchObject({ decision: "digest", digestCategory: "Possible Opportunities", primaryUrl: null });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("keeps a confidently irrelevant receipt ignored without a second model call", async () => {
    const run = vi.fn().mockResolvedValue(baseClassification({ decision: "ignore", confidence: 0.99, primaryUrl: null }));
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage({ text: "Receipt for an existing ticket purchase." }), []);
    expect(result.decision).toBe("ignore");
    expect(run).toHaveBeenCalledOnce();
  });

  it("returns the policy-enforced primary structured result", async () => {
    const run = vi.fn().mockResolvedValue({ response: JSON.stringify(baseClassification({
      primaryUrl: "https://example.org/grant/?utm_source=email",
      tags: ["film", "unknown"]
    })) });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage(), []);
    expect(result).toMatchObject({ decision: "notion", primaryUrl: "https://example.org/grant", tags: ["Film"] });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]?.[2]).toEqual({ tags: ["dustwave", "opportunity-classifier"] });
  });

  it("uses the smaller recovery classifier after a malformed primary result", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ response: "not-json" })
      .mockResolvedValueOnce({ response: JSON.stringify({
        decision: "digest",
        confidence: 0.9,
        title: "Film workshop",
        organization: "Example Arts",
        summary: "A workshop for independent filmmakers.",
        primaryUrl: "https://example.org/workshop",
        digestCategory: "Workshops & Training",
        rationale: "Relevant skills training."
      }) });
    const result = await classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage(), []);
    expect(result).toMatchObject({ decision: "digest", title: "Film workshop", digestCategory: "Workshops & Training" });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]?.[2]).toEqual({ tags: ["dustwave", "opportunity-classifier-recovery"] });
  });

  it("surfaces both failures when primary and recovery classification fail", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("primary unavailable"))
      .mockResolvedValueOnce({ response: "{}" });
    const promise = classifyMessage({ run } as unknown as Ai, runtimeConfig(), parsedMessage(), []);
    await expect(promise).rejects.toThrow("primary and recovery classification both failed");
    await expect(promise).rejects.toBeInstanceOf(AggregateError);
  });

  it("fails closed when configured with an unreviewed model", async () => {
    const run = vi.fn();
    await expect(classifyMessage(
      { run } as unknown as Ai,
      runtimeConfig({ aiModel: "@cf/some/other-model" }),
      parsedMessage(),
      []
    )).rejects.toThrow("is not supported");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("exhausted AI classification", () => {
  it("sends the email to the human-review digest", () => {
    const result = buildManualReviewClassification({
      source: "zoho",
      mailbox: "Newsletter",
      externalId: "123",
      subject: "Community opportunities roundup",
      senderName: "American Film Association",
      senderEmail: "news@example.org",
      receivedAt: "2026-08-05T12:00:00Z",
      text: "Roundup content",
      urls: ["https://example.org/roundup"],
      attachments: [],
      warnings: []
    }, new Error("Workers AI returned empty classification content"));

    expect(result.decision).toBe("digest");
    expect(result.digestCategory).toBe("Possible Opportunities");
    expect(result.primaryUrl).toBe("https://example.org/roundup");
    expect(result.summary).toContain("Review the original ZOHO email");
  });
});

describe("classification recovery", () => {
  const message = {
    source: "zoho" as const,
    mailbox: "Newsletter",
    externalId: "123",
    subject: "Community digest",
    senderName: "American Film Association",
    senderEmail: "news@example.org",
    receivedAt: "2026-08-05T12:00:00Z",
    text: "A useful film masterclass roundup.",
    urls: [],
    attachments: [],
    warnings: []
  };

  it("turns a recovered non-call into a useful digest item", () => {
    const result = mapRecoveryClassification({
      decision: "digest",
      confidence: 0.9,
      title: "American Film Association Community Digest",
      organization: "American Film Association",
      summary: "A roundup of film masterclasses and community posts.",
      primaryUrl: "https://example.org/community",
      digestCategory: "Workshops & Training",
      rationale: "Useful film-industry training content."
    }, message);

    expect(result.decision).toBe("digest");
    expect(result.summary).toContain("film masterclasses");
    expect(result.summary).not.toContain("Automatic classification");
  });

  it("holds a recovered possible call for human review", () => {
    const result = mapRecoveryClassification({
      decision: "call",
      confidence: 0.7,
      title: "Possible film fellowship",
      organization: null,
      summary: "A possible application-based film fellowship.",
      primaryUrl: "https://example.org/fellowship",
      digestCategory: null,
      rationale: "The email mentions applications."
    }, message);

    expect(result.decision).toBe("digest");
    expect(result.digestCategory).toBe("Possible Opportunities");
  });

  it("compacts oversized tracking URLs before sending evidence to Workers AI", () => {
    const opaqueUrl = `https://email.example.org/c/${"x".repeat(1_200)}`;
    const packet = buildEvidencePacket({
      ...message,
      text: `Masterclass details [${opaqueUrl}]`,
      urls: [opaqueUrl, "https://example.org/community"]
    }, []);

    expect(packet).toContain("Masterclass details");
    expect(packet).toContain("https://example.org/community");
    expect(packet).not.toContain("x".repeat(1_200));
    expect(packet.length).toBeLessThan(10_000);
  });
});

function baseClassification(overrides: Partial<Classification> = {}): Classification {
  return {
    decision: "notion",
    confidence: 0.95,
    title: "Dustwave Film Grant",
    organization: "Example Foundation",
    summary: "A film grant.",
    bodyMarkdown: "## Overview\n\nA film grant.",
    primaryUrl: "https://example.org/grant?utm_source=email",
    applicationUrl: "https://example.org/apply",
    dueDate: "2026-10-01",
    applicationOpenStart: "2026-09-01",
    applicationOpenEnd: "2026-10-01",
    type: "Grant",
    tags: ["Film"],
    digestCategory: null,
    eligibleStates: ["New Mexico", "Illinois", "Pennsylvania"],
    explicitlyExcludedStates: [],
    evidence: ["Applications are open."],
    rationale: "A concrete application-based funding opportunity.",
    ...overrides
  };
}
