import { z } from "zod";
import { caption, type FigureDef, label, optional, pick, whole } from "./common";

// Quiz: questions with choices, one at a time (proto/figures/shapes.md 7, js/quiz.js). The answer is the index of the
// right choice, from 0. The prototype's need() checks are the zod limits and the check below.

const questionCount = "A quiz has 1 to 10 questions.";
const choiceCount = "A question has 2 to 6 choices.";

export const quizProps = z.object({
  title: optional(label()),
  questions: z.array(z.object({
    prompt: z.string().min(1).max(300),
    choices: z.array(z.string().min(1).max(160)).min(2, { error: choiceCount }).max(6, { error: choiceCount }),
    answer: whole(),
    explain: z.string().min(1).max(300),
  })).min(1, { error: questionCount }).max(10, { error: questionCount }),
  caption: caption(),
});

type QuizProps = z.infer<typeof quizProps>;

function check(props: QuizProps, ctx: z.RefinementCtx) {
  for (const [k, question] of props.questions.entries()) {
    if (!Array.isArray(question.choices)) continue;
    const last = question.choices.length - 1;
    if (!(Number.isInteger(question.answer) && question.answer >= 0 && question.answer <= last)) {
      ctx.addIssue({ code: "custom", message: `Question ${k + 1}: answer must be the index of a choice, 0 to ${last}.`, path: ["questions", k, "answer"] });
    }
  }
}

function publicProps(props: Record<string, unknown>) {
  const out = pick(props, ["title", "caption", "v"]);
  if (Array.isArray(props.questions)) {
    out.questions = props.questions.map((question: Record<string, unknown>) => ({
      ...pick(question, ["prompt", "answer", "explain"]),
      choices: Array.isArray(question.choices) ? question.choices.map(String) : [],
    }));
  }
  return out;
}

export const quiz: FigureDef = {
  objects: [quizProps],
  schema: quizProps.superRefine(check) as z.ZodType<Record<string, unknown>>,
  noun: "quiz",
  artifactNouns: ["quiz"],
  decision: "Use Quiz for 1 to 10 questions of 2 to 6 choices; answer is the right choice's index from 0.",
  examples: [
    { root: "q", elements: { q: { type: "Quiz", props: { questions: [{ prompt: "2 + 2?", choices: ["3", "4"], answer: 1, explain: "Two and two make four." }] }, children: [] } } },
  ],
  actions: () => [],
  PUBLIC_FIELDS: ["title", "questions", "caption"],
  publicProps,
};
