/**
 * Dynamic Mental Math Equation Generator
 * Always produces an exact answer + 3 unique plausible nearby distractors.
 */

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function generateMentalMathQuestion(difficulty = 'medium', seq = 1) {
  let a;
  let b;
  let c;
  let expr;
  let displayExpr;
  let answer;

  const roll = Math.random();
  if (difficulty === 'easy') {
    if (roll < 0.4) {
      a = randInt(12, 48);
      b = randInt(11, 39);
      expr = `${a} + ${b}`;
      displayExpr = `${a} + ${b}`;
      answer = a + b;
    } else if (roll < 0.75) {
      a = randInt(35, 95);
      b = randInt(12, Math.min(34, a - 5));
      expr = `${a} - ${b}`;
      displayExpr = `${a} - ${b}`;
      answer = a - b;
    } else {
      a = randInt(3, 12);
      b = randInt(3, 12);
      expr = `${a} * ${b}`;
      displayExpr = `${a} × ${b}`;
      answer = a * b;
    }
  } else if (difficulty === 'hard') {
    if (roll < 0.4) {
      a = randInt(12, 24);
      b = randInt(4, 9);
      c = randInt(10, 35);
      expr = `(${a} * ${b}) - ${c}`;
      displayExpr = `(${a} × ${b}) - ${c}`;
      answer = a * b - c;
    } else if (roll < 0.7) {
      a = randInt(13, 29);
      b = randInt(6, 9);
      expr = `${a} * ${b}`;
      displayExpr = `${a} × ${b}`;
      answer = a * b;
    } else {
      b = randInt(6, 12);
      const q = randInt(8, 18);
      a = b * q;
      c = randInt(9, 28);
      expr = `(${a} / ${b}) + ${c}`;
      displayExpr = `(${a} ÷ ${b}) + ${c}`;
      answer = q + c;
    }
  } else {
    if (roll < 0.35) {
      a = randInt(7, 15);
      b = randInt(4, 9);
      c = randInt(6, 20);
      expr = `(${a} * ${b}) + ${c}`;
      displayExpr = `(${a} × ${b}) + ${c}`;
      answer = a * b + c;
    } else if (roll < 0.7) {
      b = randInt(4, 12);
      const q = randInt(5, 14);
      a = b * q;
      expr = `${a} / ${b}`;
      displayExpr = `${a} ÷ ${b}`;
      answer = q;
    } else {
      a = randInt(45, 99);
      b = randInt(23, 68);
      expr = `${a} + ${b}`;
      displayExpr = `${a} + ${b}`;
      answer = a + b;
    }
  }

  const distractors = new Set();
  const offsets = shuffle([1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 10, -10]);
  for (const off of offsets) {
    if (distractors.size >= 3) break;
    const cand = answer + off;
    if (cand > 0 && cand !== answer) distractors.add(cand);
  }
  let extra = 6;
  while (distractors.size < 3) {
    distractors.add(answer + extra++);
  }

  const options = shuffle([answer, ...distractors]).map(String);
  const correctIndex = options.indexOf(String(answer));

  return {
    id: `mm_dyn_${Date.now().toString(36)}_${seq}`,
    category_slug: 'mental_math',
    card_type: 'text',
    difficulty,
    question_ar: `احسب بسرعة: ${displayExpr} = ؟`,
    options_ar: options,
    correct_index: correctIndex,
    explanation_ar: `الناتج الصحيح للمعادلة ${displayExpr} هو ${answer}.`,
    metadata: { expression: expr, generated: true }
  };
}
