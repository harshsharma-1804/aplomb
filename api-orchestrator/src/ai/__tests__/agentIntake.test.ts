import { describe, expect, it } from "vitest";
import { answerIntake, answerValue, beginIntake, type AgentIntake } from "../agentIntake.js";

// Speech-to-text writes the same spoken number in many ways, depending on how the caller says it.
describe("intake answers as people say them", () => {
  it.each([
    "9988776655",
    "99887 76655",
    "99 88 77 66 55.",
    "99, 88, 77, 66, 55",
    "99. 88. 77. 66. 55.",
    "+91 99887-76655",
    "nine nine eight eight seven seven six six five five",
    "ninety nine eighty eight seventy seven sixty six fifty five",
    "Ninety-nine, eighty-eight, seventy-seven, sixty-six, fifty-five.",
    "double nine double eight double seven double six double five",
    "Yeah, it's 99887 76655.",
    "My mobile number is 99 88 77 66 55",
    "Okay so 9 9 8 8 7 7 6 6 5 5",
  ])("reads the mobile number in %j", said => {
    expect(answerValue("phone", said)?.toString().slice(-10)).toBe("9988776655");
  });

  it("reads zeros said as oh, teens and triples", () => {
    expect(answerValue("phone", "nine eight seven oh oh four three two one oh")).toBe("9870043210");
    expect(answerValue("phone", "triple five, twelve, nineteen, seventy")).toBe("555121970");
    expect(answerValue("code", "four oh two one")).toBe("4021");
  });

  it.each([
    "NH-390627",
    "NH 390627.",
    "N H 3 9 0 6 2 7",
    "Yeah, NH 390627.",
    "It's NH three nine oh six two seven",
    "My policy number is NH 390627",
    "Okay. N H thirty nine oh six twenty seven.",
  ])("keeps only the policy number in %j", said => {
    expect(answerValue("reference", said)?.toString().replace(/-/g, "")).toBe("NH390627");
  });

  it.each(["Anitch 390627.", "Annie, 390627", "Enage three nine oh six two seven", "390627"])(
    "drops a word that spoken letters came back as, in %j", said => {
      expect(answerValue("reference", said)).toBe("390627");  // the record system adds its own prefix
    });

  it("keeps letters written as capitals", () => {
    expect(answerValue("reference", "It's ABC 1234")).toBe("ABC1234");
  });

  it("still turns away answers that hold no number", () => {
    expect(answerValue("phone", "I don't remember")).toBeUndefined();
    expect(answerValue("reference", "yeah")).toBeUndefined();
    expect(answerValue("code", "one two")).toBeUndefined();
  });

  it("keeps numbers and other answer types working", () => {
    expect(answerValue("number", "twenty five")).toBe(25);
    expect(answerValue("number", "3.5")).toBe(3.5);
    expect(answerValue("email", "asha at example dot com")).toBe("asha@example.com");
    expect(answerValue("boolean", "Yes.")).toBe(true);
  });
});

describe("a number read out in pieces on a call", () => {
  const intake: AgentIntake = {
    enabled: true, intro: {}, handoff: {}, verify_record: false, max_attempts: 3,
    questions: [{ id: "mobile", kind: "phone", prompt: { en: "What is your mobile number?" } }],
  };
  const scope = { deployment: "d", origin: "o", subject: "s", verifier: null, channel: "voice" as const };
  const verify = async () => undefined;

  it("waits quietly for the rest and joins the pieces", async () => {
    const state = beginIntake(scope, intake)!;
    expect(await answerIntake(state, intake, "99 88", "en", "en", verify, true)).toMatchObject({ status: "pending", message: "" });
    expect(await answerIntake(state, intake, "77 66 55", "en", "en", verify, true)).toMatchObject({ status: "complete" });
  });

  it("answers when the caller says something else while it waits", async () => {
    const state = beginIntake(scope, intake)!;
    expect((await answerIntake(state, intake, "99 88", "en", "en", verify, true)).message).toBe("");
    const reply = await answerIntake(state, intake, "Hello? Are you there?", "en", "en", verify, true);
    expect(reply.message).toMatch(/couldn’t read that answer/);
  });

  it("asks again in chat, where answers don't arrive in pieces", async () => {
    const state = beginIntake({ ...scope, channel: "chat" }, intake)!;
    const reply = await answerIntake(state, intake, "99 88", "en", "en", verify);
    expect(reply.message).toMatch(/couldn’t read that answer/);
  });
});
