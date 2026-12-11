import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raiseAnswer, type FigureAnswer } from "./answer";
import { moveCards, startCards, type CardsMove, type CardsRun } from "./cards-run";
import { moveQuiz, startQuiz, type QuizMove, type QuizRun } from "./quiz-run";
import { moveSteps, type StepsRun } from "./steps-run";

// The answers the three lessons raise, through the same path their drawings use: each run module returns the event a
// move raises, and raiseAnswer hands it to the host's onAnswer. A spy on fetch proves nothing is ever sent.

const quizFixture = JSON.parse(readFileSync("scripts/qa/fixtures/figures/07-quiz.json", "utf8"));
const questions = quizFixture.elements.quiz.props.questions as { choices: string[]; answer: number }[];

function withFetchSpy(run: () => void) {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.reject(new Error("no request may leave a lesson"));
  }) as typeof fetch;
  try {
    run();
  } finally {
    globalThis.fetch = real;
  }
  return calls;
}

function quizDriver(onAnswer?: (answer: FigureAnswer) => void) {
  let run: QuizRun = startQuiz(questions.length);
  return {
    move(move: QuizMove) {
      const next = moveQuiz(run, move, questions);
      run = next.run;
      if (next.answer) raiseAnswer(next.answer, onAnswer);
    },
    get run() {
      return run;
    },
  };
}

test("Quiz: one answer when the score screen opens, with every pick in question order", () => {
  const events: FigureAnswer[] = [];
  const sent = withFetchSpy(() => {
    const quiz = quizDriver((answer) => events.push(answer));
    // Right, wrong, right, right, wrong. A second pick on a question is locked out, and Next needs a pick first.
    const choices = [1, 0, 2, 3, 1];
    for (const [question, choice] of choices.entries()) {
      quiz.move({ kind: "next" });
      quiz.move({ kind: "pick", choice });
      quiz.move({ kind: "pick", choice: questions[question].answer });
      quiz.move({ kind: "next" });
    }
    assert.equal(quiz.run.phase, "done");
    quiz.move({ kind: "review" });
    quiz.move({ kind: "review" });
    quiz.move({ kind: "next" });
  });
  assert.equal(sent, 0);
  assert.equal(events.length, 1, `expected 1 event, got ${events.length}`);
  assert.deepEqual(events[0], {
    kind: "quiz",
    picks: [
      { question: 0, choice: 1, correct: true },
      { question: 1, choice: 0, correct: false },
      { question: 2, choice: 2, correct: true },
      { question: 3, choice: 3, correct: true },
      { question: 4, choice: 1, correct: false },
    ],
    correct: 3,
    total: 5,
  });
});

test("Quiz: Try again starts from the first question, and the score screen raises its answer again", () => {
  const events: FigureAnswer[] = [];
  const quiz = quizDriver((answer) => events.push(answer));
  const finish = (pick: (question: number) => number) => {
    for (let question = 0; question < questions.length; question++) {
      quiz.move({ kind: "pick", choice: pick(question) });
      quiz.move({ kind: "next" });
    }
  };
  finish((question) => questions[question].answer);
  quiz.move({ kind: "restart" });
  assert.deepEqual(quiz.run, { phase: "ask", at: 0, picks: [null, null, null, null, null] });
  finish(() => 0);
  assert.equal(events.length, 2, `expected 2 events, got ${events.length}`);
  assert.equal(events[0].kind === "quiz" && events[0].correct, 5);
  assert.equal(events[1].kind === "quiz" && events[1].correct, 1);
});

test("Quiz: a pick outside the choices does nothing", () => {
  const quiz = quizDriver();
  quiz.move({ kind: "pick", choice: 4 });
  quiz.move({ kind: "pick", choice: -1 });
  assert.equal(quiz.run.phase, "ask");
  quiz.move({ kind: "pick", choice: 3 });
  assert.deepEqual(quiz.run, { phase: "told", at: 0, picks: [3, null, null, null, null] });
});

function cardsDriver(total: number, onAnswer?: (answer: FigureAnswer) => void) {
  let run: CardsRun = startCards(total);
  return {
    move(move: CardsMove) {
      const next = moveCards(run, move, total);
      run = next.run;
      if (next.answer) raiseAnswer(next.answer, onAnswer);
    },
    get run() {
      return run;
    },
  };
}

const top = (run: CardsRun) => (run.phase === "study" ? run.order[run.pos] : null);

test("Flashcards: one answer when the deck ends, with disjoint ascending piles and the last mark winning", () => {
  const events: FigureAnswer[] = [];
  const sent = withFetchSpy(() => {
    const deck = cardsDriver(4, (answer) => events.push(answer));
    deck.move({ kind: "grade", grade: "again" });
    assert.equal(top(deck.run), 1, "Again sends card 0 behind the deck");
    deck.move({ kind: "grade", grade: "known" });
    // An arrow moves on without a grade: card 2 is never graded.
    deck.move({ kind: "step", by: 1 });
    deck.move({ kind: "grade", grade: "again" });
    assert.equal(top(deck.run), 0, "card 0 comes back after the rest");
    deck.move({ kind: "grade", grade: "known" });
    assert.equal(top(deck.run), 3, "card 3 was sent back once, so it comes back once");
    deck.move({ kind: "grade", grade: "again" });
    assert.equal(deck.run.phase, "end");
  });
  assert.equal(sent, 0);
  assert.equal(events.length, 1, `expected 1 event, got ${events.length}`);
  assert.deepEqual(events[0], { kind: "flashcards", known: [0, 1], again: [3], total: 4 });
});

test("Flashcards: the review of the cards marked Again ends the deck again, with the new marks", () => {
  const events: FigureAnswer[] = [];
  const deck = cardsDriver(2, (answer) => events.push(answer));
  deck.move({ kind: "grade", grade: "known" });
  deck.move({ kind: "grade", grade: "again" });
  deck.move({ kind: "grade", grade: "again" });
  assert.equal(deck.run.phase, "end");
  deck.move({ kind: "restart", cards: "again" });
  const reviewing = deck.run as CardsRun;
  assert.equal(reviewing.phase === "study" && reviewing.order.join(), "1");
  deck.move({ kind: "grade", grade: "known" });
  assert.deepEqual(events, [
    { kind: "flashcards", known: [0], again: [1], total: 2 },
    { kind: "flashcards", known: [0, 1], again: [], total: 2 },
  ]);
});

test("Flashcards: a flip turns the top card, an arrow back returns, and the last card needs a grade to end", () => {
  const deck = cardsDriver(2);
  deck.move({ kind: "flip" });
  assert.equal(deck.run.phase === "study" && deck.run.flipped, true);
  deck.move({ kind: "step", by: 1 });
  assert.equal(deck.run.phase === "study" && deck.run.flipped, false, "a new card shows its front");
  assert.equal(top(deck.run), 1);
  deck.move({ kind: "step", by: 1 });
  assert.equal(top(deck.run), 1, "an arrow does not end the deck");
  deck.move({ kind: "step", by: -1 });
  assert.equal(top(deck.run), 0);
  deck.move({ kind: "step", by: -1 });
  assert.equal(top(deck.run), 0);
});

test("Steps: one answer per arrival at the last step, End from the first step included", () => {
  const events: FigureAnswer[] = [];
  let run: StepsRun = { at: 0, playing: false };
  const move = (to: number) => {
    const next = moveSteps(run, { kind: "go", to }, 5);
    run = next.run;
    if (next.answer) raiseAnswer(next.answer, (answer) => events.push(answer));
  };
  move(4);
  move(4);
  move(3);
  move(4);
  assert.deepEqual(events, [{ kind: "steps", completed: 5, total: 5 }, { kind: "steps", completed: 5, total: 5 }]);
});

test("an answer with no handler goes nowhere and sends nothing", () => {
  const sent = withFetchSpy(() => raiseAnswer({ kind: "steps", completed: 2, total: 2 }));
  assert.equal(sent, 0);
});
