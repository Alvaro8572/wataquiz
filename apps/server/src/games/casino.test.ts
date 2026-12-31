import test from "node:test";
import assert from "node:assert/strict";
import {
  CASINO_DADOS_TIMER_MS,
  CASINO_RELOJ_TIERS,
  CASINO_RULETA_CELLS,
  CASINO_START_COINS,
  CASINO_TODO_O_NADA_TIMER_MS,
  CASINO_VEINTIUNA_LIMIT,
  CASINO_VEINTIUNA_TIMER_MS,
  answerCasinoQuestion,
  beginCasinoRound,
  buildCasinoPodium,
  casinoWcToPoints,
  chooseCasinoRelojTier,
  chooseCasinoRuletaCell,
  countCasinoVotes,
  createCasinoPayload,
  decideCasino,
  getRuletaTimerMs,
  pickCasinoQuestion,
  pickVotedSubgame,
  resolveCasinoVoting,
  startCasinoAttempt,
  submitCasinoVote,
  type CasinoPayload,
  type CasinoSubgame,
} from "./casino";
import type { EligibleQuestionBank, Question } from "./preguntas";

function makeQuestion(index: number): Question {
  const opciones = [
    `correcta-${index}`,
    `incorrecta-a-${index}`,
    `incorrecta-b-${index}`,
    `incorrecta-c-${index}`,
  ];
  return {
    id: `q-${index}`,
    tematica: "Test",
    subtematica: "Sub",
    tipo: "text",
    enunciado: `Pregunta ${index}`,
    opciones,
    correcta: opciones[0],
    media_url: "",
    media_type: "text",
  };
}

function makeBank(count = 1): EligibleQuestionBank {
  const questions = Array.from({ length: count }, (_, i) => makeQuestion(i));
  return {
    groups: [{ tematica: "Test", subtematica: "Sub", questions }],
    tematicas: ["Test"],
    subtematicasByTematica: { Test: ["Sub"] },
  };
}

function newPayload(playerIds = ["p1"]): CasinoPayload {
  const payload = createCasinoPayload(playerIds, 1);
  assert.equal(beginCasinoRound(payload, playerIds, 0, () => 0), true);
  return payload;
}

const constRng = (value: number) => () => value;

function startSubgame(
  payload: CasinoPayload,
  subgame: CasinoSubgame,
  bank: EligibleQuestionBank,
  rng: () => number = constRng(0.5)
) {
  const voterIds = Object.keys(payload.coinsByPlayer);
  const voter = payload.activePlayerId ?? voterIds[0] ?? "p1";
  const vote = submitCasinoVote(payload, voter, subgame, voterIds);
  if (!vote.ok) throw new Error(vote.error);
  return resolveCasinoVoting(payload, voterIds, bank, rng);
}

/* ------------------------------------------------------------------ */
/*  Votación por ronda                                                */
/* ------------------------------------------------------------------ */

test("Votación: gana la mayoría y el empate se define al azar entre empatados", () => {
  assert.deepEqual(
    countCasinoVotes(
      { a: "ruleta", b: "dados", c: "dados" },
      ["a", "b", "c"]
    ),
    { ruleta: 1, veintiuna: 0, dados: 2, reloj: 0, todo_o_nada: 0 }
  );

  assert.equal(
    pickVotedSubgame({ a: "ruleta", b: "dados", c: "dados" }, ["a", "b", "c"], constRng(0)),
    "dados"
  );
  // Empate ruleta/dados: rng 0 elige el primero en el orden canónico.
  assert.equal(
    pickVotedSubgame({ a: "ruleta", b: "dados" }, ["a", "b"], constRng(0)),
    "ruleta"
  );
  assert.equal(
    pickVotedSubgame({ a: "ruleta", b: "dados" }, ["a", "b"], constRng(0.999)),
    "dados"
  );
  // Sin votos: se elige uno al azar entre los 5.
  assert.equal(pickVotedSubgame({}, ["a"], constRng(0)), "ruleta");
  assert.equal(pickVotedSubgame({}, ["a"], constRng(0.999)), "todo_o_nada");
});

test("Votación: registra votos, valida sub-juego y arranca el ganador", () => {
  const bank = makeBank();
  const payload = newPayload(["a", "b", "c"]);
  assert.equal(payload.phase, "voting");

  const first = submitCasinoVote(payload, "a", "dados", ["a", "b", "c"]);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.allVoted, false);
  assert.equal(payload.votes?.a, "dados");

  const invalid = submitCasinoVote(payload, "b", "trampa", ["a", "b", "c"]);
  assert.equal(invalid.ok, false);

  const notPlayer = submitCasinoVote(payload, "z", "ruleta", ["a", "b", "c"]);
  assert.equal(notPlayer.ok, false);

  const second = submitCasinoVote(payload, "b", "dados", ["a", "b", "c"]);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.allVoted, false);

  const third = submitCasinoVote(payload, "c", "ruleta", ["a", "b", "c"]);
  assert.equal(third.ok, true);
  if (!third.ok) return;
  assert.equal(third.allVoted, true);

  const resolved = resolveCasinoVoting(payload, ["a", "b", "c"], bank, constRng(0.5));
  assert.equal(resolved.ok, true);
  assert.equal(payload.subgame, "dados");
  assert.equal(payload.phase, "question");
  assert.ok(payload.currentQuestion);
});

/* ------------------------------------------------------------------ */
/*  Conversión de puntos                                              */
/* ------------------------------------------------------------------ */

test("Puntos: 5 WC = 1 pt con truncamiento (también negativos)", () => {
  assert.equal(casinoWcToPoints(0), 0);
  assert.equal(casinoWcToPoints(4), 0);
  assert.equal(casinoWcToPoints(5), 1);
  assert.equal(casinoWcToPoints(9), 1);
  assert.equal(casinoWcToPoints(14), 2);
  assert.equal(casinoWcToPoints(15), 3);
  assert.equal(casinoWcToPoints(100), 20);
  assert.equal(casinoWcToPoints(123), 24);
  assert.equal(casinoWcToPoints(-4), 0);
  assert.equal(casinoWcToPoints(-7), -1);
  assert.equal(casinoWcToPoints(-10), -2);
});

/* ------------------------------------------------------------------ */
/*  Dados del Destino                                                 */
/* ------------------------------------------------------------------ */

test("Dados: acierto paga 10 × dado y error resta 10", () => {
  const bank = makeBank();
  // rng 0.5 => dado = 1 + floor(0.5 * 6) = 4
  const payload = newPayload();
  const chosen = startSubgame(payload, "dados", bank, constRng(0.5));
  assert.equal(chosen.ok, true);
  assert.equal(payload.dado, 4);
  assert.equal(payload.timerMs, CASINO_DADOS_TIMER_MS);

  const question = payload.currentQuestion!;
  const hit = answerCasinoQuestion(payload, question.correcta, false);
  assert.equal(hit.ok, true);
  if (!hit.ok) return;
  assert.equal(hit.reveal.delta, 40);
  assert.equal(hit.reveal.coins, CASINO_START_COINS + 40);
  assert.equal(payload.coinsByPlayer.p1, 140);
  assert.equal(hit.next, "turnEnd");

  const payload2 = newPayload();
  startSubgame(payload2, "dados", bank, constRng(0.5));
  const wrong = answerCasinoQuestion(
    payload2,
    payload2.currentQuestion!.opciones.find(
      (option) => option !== payload2.currentQuestion!.correcta
    )!,
    false
  );
  assert.equal(wrong.ok, true);
  if (!wrong.ok) return;
  assert.equal(wrong.reveal.delta, -10);
  assert.equal(wrong.reveal.coins, CASINO_START_COINS - 10);
  assert.equal(payload2.coinsByPlayer.p1, 90);
});

/* ------------------------------------------------------------------ */
/*  Contra el Reloj                                                   */
/* ------------------------------------------------------------------ */

test("Contra el Reloj: timer y pago por tier, error resta 20", () => {
  const bank = makeBank();

  for (const tier of CASINO_RELOJ_TIERS) {
    const payload = newPayload();
    const chosen = startSubgame(payload, "reloj", bank, constRng(0.5));
    assert.equal(chosen.ok, true);
    if (!chosen.ok) continue;
    assert.equal(chosen.kind, "choose_tier");

    const tierChoice = chooseCasinoRelojTier(
      payload,
      tier.tier,
      bank,
      constRng(0.5)
    );
    assert.equal(tierChoice.ok, true);
    assert.equal(payload.timerMs, tier.timerMs);

    const result = answerCasinoQuestion(
      payload,
      payload.currentQuestion!.correcta,
      false
    );
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal(
      result.reveal.delta,
      20 * tier.multiplier,
      `tier ${tier.tier} debería pagar 20 × ${tier.multiplier}`
    );
    assert.equal(payload.coinsByPlayer.p1, CASINO_START_COINS + 20 * tier.multiplier);
  }

  const wrongPayload = newPayload();
  startSubgame(wrongPayload, "reloj", bank, constRng(0.5));
  chooseCasinoRelojTier(wrongPayload, 3, bank, constRng(0.5));
  const wrong = answerCasinoQuestion(wrongPayload, "respuesta-mala", false);
  assert.equal(wrong.ok, true);
  if (!wrong.ok) return;
  assert.equal(wrong.reveal.delta, -20);
  assert.equal(wrongPayload.coinsByPlayer.p1, 80);
});

/* ------------------------------------------------------------------ */
/*  Todo o Nada                                                       */
/* ------------------------------------------------------------------ */

test("Todo o Nada: 2 opciones, 5s, pozo duplicado, cobro y pérdida", () => {
  const bank = makeBank();
  const payload = newPayload();
  const chosen = startSubgame(payload, "todo_o_nada", bank, constRng(0.5));
  assert.equal(chosen.ok, true);
  assert.equal(payload.phase, "question");
  assert.equal(payload.todoPot, 10);
  assert.equal(payload.options?.length, 2);
  assert.ok(payload.options?.includes(payload.currentQuestion!.correcta));
  assert.equal(payload.timerMs, CASINO_TODO_O_NADA_TIMER_MS);

  const first = answerCasinoQuestion(
    payload,
    payload.currentQuestion!.correcta,
    false
  );
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.next, "decision");
  assert.equal(first.reveal.stage, "decision");
  assert.equal(first.reveal.todoPot, 20);
  assert.equal(first.reveal.delta, 0);
  assert.equal(payload.phase, "decision");
  assert.equal(payload.coinsByPlayer.p1, CASINO_START_COINS);

  const nextQuestion = decideCasino(payload, "continue", bank, constRng(0.5));
  assert.equal(nextQuestion.ok, true);
  if (!nextQuestion.ok) return;
  assert.equal(nextQuestion.kind, "question");
  assert.equal(payload.todoPot, 20);
  assert.equal(payload.options?.length, 2);
  assert.equal(payload.timerMs, CASINO_TODO_O_NADA_TIMER_MS);

  const second = answerCasinoQuestion(
    payload,
    payload.currentQuestion!.correcta,
    false
  );
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.reveal.todoPot, 40);

  const collected = decideCasino(payload, "collect", bank, constRng(0.5));
  assert.equal(collected.ok, true);
  if (!collected.ok) return;
  assert.equal(collected.kind, "reveal");
  assert.equal(collected.reveal.banked, true);
  assert.equal(collected.reveal.delta, 40);
  assert.equal(payload.coinsByPlayer.p1, CASINO_START_COINS + 40);
  assert.equal(collected.reveal.roundOver, true);

  // Error: pierde todo el pozo del turno.
  const losePayload = newPayload();
  startSubgame(losePayload, "todo_o_nada", bank, constRng(0.5));
  answerCasinoQuestion(losePayload, losePayload.currentQuestion!.correcta, false);
  decideCasino(losePayload, "continue", bank, constRng(0.5));
  const lost = answerCasinoQuestion(losePayload, "respuesta-mala", false);
  assert.equal(lost.ok, true);
  if (!lost.ok) return;
  assert.equal(lost.next, "turnEnd");
  assert.equal(lost.reveal.delta, 0);
  assert.equal(lost.reveal.lostPot, 20);
  assert.equal(lost.reveal.roundOver, true);
  assert.equal(losePayload.coinsByPlayer.p1, CASINO_START_COINS);
  assert.equal(losePayload.todoPot, 0);
});

/* ------------------------------------------------------------------ */
/*  21 Preguntas                                                      */
/* ------------------------------------------------------------------ */

test("21 Preguntas: carta de 10-30, plantarse cobra y error pierde el pozo", () => {
  const bank = makeBank();
  // rng 0.7 => carta = 10 + 5 * floor(0.7 * 5) = 25
  const payload = newPayload();
  const chosen = startSubgame(payload, "veintiuna", bank, constRng(0.7));
  assert.equal(chosen.ok, true);
  assert.equal(payload.timerMs, CASINO_VEINTIUNA_TIMER_MS);

  const hit = answerCasinoQuestion(
    payload,
    payload.currentQuestion!.correcta,
    false,
    constRng(0.7)
  );
  assert.equal(hit.ok, true);
  if (!hit.ok) return;
  assert.equal(hit.next, "decision");
  assert.equal(hit.reveal.card, 25);
  assert.deepEqual(hit.reveal.cards, [25]);
  assert.equal(hit.reveal.pot, 25);
  assert.equal(payload.phase, "decision");

  const stand = decideCasino(payload, "stand", bank, constRng(0.7));
  assert.equal(stand.ok, true);
  if (!stand.ok) return;
  assert.equal(stand.kind, "reveal");
  assert.equal(stand.reveal.banked, true);
  assert.equal(stand.reveal.delta, 25);
  assert.equal(payload.coinsByPlayer.p1, CASINO_START_COINS + 25);
  assert.equal(stand.reveal.roundOver, true);

  // Error en una pregunta: fin del turno perdiendo lo acumulado.
  const wrongPayload = newPayload();
  startSubgame(wrongPayload, "veintiuna", bank, constRng(0.7));
  answerCasinoQuestion(
    wrongPayload,
    wrongPayload.currentQuestion!.correcta,
    false,
    constRng(0.7)
  );
  decideCasino(wrongPayload, "hit", bank, constRng(0.7));
  const wrong = answerCasinoQuestion(wrongPayload, "respuesta-mala", false, constRng(0.7));
  assert.equal(wrong.ok, true);
  if (!wrong.ok) return;
  assert.equal(wrong.next, "turnEnd");
  assert.equal(wrong.reveal.delta, 0);
  assert.equal(wrong.reveal.lostPot, 25);
  assert.equal(wrongPayload.coinsByPlayer.p1, CASINO_START_COINS);
});

test("21 Preguntas: superar 100 WC hace bust y pierde lo acumulado", () => {
  const bank = makeBank();
  // rng 0.999 => cada carta vale 30 WC.
  const payload = newPayload();
  startSubgame(payload, "veintiuna", bank, constRng(0.999));

  for (let round = 1; round <= 3; round++) {
    const result = answerCasinoQuestion(
      payload,
      payload.currentQuestion!.correcta,
      false,
      constRng(0.999)
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.next, "decision");
    assert.equal(result.reveal.pot, round * 30);
    const next = decideCasino(payload, "hit", bank, constRng(0.999));
    assert.equal(next.ok, true);
    assert.equal(payload.phase, "question");
  }

  const fourth = answerCasinoQuestion(
    payload,
    payload.currentQuestion!.correcta,
    false,
    constRng(0.999)
  );
  assert.equal(fourth.ok, true);
  if (!fourth.ok) return;
  assert.equal(fourth.next, "turnEnd");
  assert.equal(fourth.reveal.bust, true);
  assert.equal(fourth.reveal.pot, 120);
  assert.ok(Number(fourth.reveal.pot) > CASINO_VEINTIUNA_LIMIT);
  assert.equal(fourth.reveal.delta, 0);
  assert.equal(payload.coinsByPlayer.p1, CASINO_START_COINS);
});

/* ------------------------------------------------------------------ */
/*  Ruleta de Puntos                                                  */
/* ------------------------------------------------------------------ */

test("Ruleta: tiers de timer 15s / 12s / 8s y valores 10..200", () => {
  assert.equal(getRuletaTimerMs(10), 15000);
  assert.equal(getRuletaTimerMs(40), 15000);
  assert.equal(getRuletaTimerMs(50), 12000);
  assert.equal(getRuletaTimerMs(100), 12000);
  assert.equal(getRuletaTimerMs(125), 8000);
  assert.equal(getRuletaTimerMs(200), 8000);

  for (const cell of CASINO_RULETA_CELLS) {
    assert.ok(cell.value >= 10 && cell.value <= 200);
    assert.equal(cell.timerMs, getRuletaTimerMs(cell.value));
  }
  assert.equal(new Set(CASINO_RULETA_CELLS.map((cell) => cell.timerMs)).size, 3);
});

test("Ruleta: acierto suma el valor, error lo resta (puede quedar negativo)", () => {
  const bank = makeBank();
  const payload = newPayload();
  const chosen = startSubgame(payload, "ruleta", bank, constRng(0.5));
  assert.equal(chosen.ok, true);
  if (!chosen.ok) return;
  assert.equal(chosen.kind, "choose_cell");

  const cell = chooseCasinoRuletaCell(payload, "c200", bank, constRng(0.5));
  assert.equal(cell.ok, true);
  assert.equal(payload.timerMs, 8000);
  const hit = answerCasinoQuestion(
    payload,
    payload.currentQuestion!.correcta,
    false
  );
  assert.equal(hit.ok, true);
  if (!hit.ok) return;
  assert.equal(hit.reveal.delta, 200);
  assert.equal(payload.coinsByPlayer.p1, 300);

  const wrongPayload = newPayload();
  startSubgame(wrongPayload, "ruleta", bank, constRng(0.5));
  chooseCasinoRuletaCell(wrongPayload, "c200", bank, constRng(0.5));
  const wrong = answerCasinoQuestion(wrongPayload, "respuesta-mala", false);
  assert.equal(wrong.ok, true);
  if (!wrong.ok) return;
  assert.equal(wrong.reveal.delta, -200);
  assert.equal(wrongPayload.coinsByPlayer.p1, -100);
});

/* ------------------------------------------------------------------ */
/*  Selección de preguntas por categoría                              */
/* ------------------------------------------------------------------ */

function makeCategoryQuestion(
  tematica: string,
  subtematica: string,
  id: string
): Question {
  const opciones = [
    `correcta-${id}`,
    `incorrecta-a-${id}`,
    `incorrecta-b-${id}`,
    `incorrecta-c-${id}`,
  ];
  return {
    id,
    tematica,
    subtematica,
    tipo: "text",
    enunciado: `Pregunta ${id}`,
    opciones,
    correcta: opciones[0],
    media_url: "",
    media_type: "text",
  };
}

function makeCategorizedBank(
  specs: Array<{ tematica: string; subtematica?: string; ids: string[] }>
): EligibleQuestionBank {
  const groups = specs.map((spec) => {
    const subtematica = spec.subtematica ?? "Sub";
    return {
      tematica: spec.tematica,
      subtematica,
      questions: spec.ids.map((id) =>
        makeCategoryQuestion(spec.tematica, subtematica, id)
      ),
    };
  });
  const tematicas = specs.map((spec) => spec.tematica);
  const subtematicasByTematica: Record<string, string[]> = {};
  for (const spec of specs) {
    subtematicasByTematica[spec.tematica] = [spec.subtematica ?? "Sub"];
  }
  return { groups, tematicas, subtematicasByTematica };
}

function seqRng(values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 0;
    index += 1;
    return value;
  };
}

test("Casino: cada categoría pesa igual aunque tenga muchas menos preguntas", () => {
  const bank = makeCategorizedBank([
    {
      tematica: "Fútbol",
      subtematica: "Títulos",
      ids: Array.from({ length: 9 }, (_, i) => `f-${i}`),
    },
    { tematica: "Anime", subtematica: "Pokémon", ids: ["a-0"] },
  ]);

  // rng 0.5 elige la segunda categoría (Anime); en un sorteo uniforme
  // sobre las 10 preguntas caería en Fútbol (índice 5).
  const payload = newPayload();
  const anime = pickCasinoQuestion(bank, payload, seqRng([0.5, 0.999]));
  assert.equal(anime?.tematica, "Anime");
  assert.equal(anime?.id, "a-0");
  assert.deepEqual(payload.usedQuestionIds, ["a-0"]);

  // rng 0 elige la primera categoría (Fútbol) y su primera pregunta.
  const payload2 = newPayload();
  const futbol = pickCasinoQuestion(bank, payload2, seqRng([0, 0]));
  assert.equal(futbol?.tematica, "Fútbol");
  assert.equal(futbol?.id, "f-0");

  // rng 0.499 elige Fútbol y la quinta pregunta de su pool (0.499 * 9 = 4).
  const payload3 = newPayload();
  const futbolMid = pickCasinoQuestion(bank, payload3, seqRng([0.499, 0.499]));
  assert.equal(futbolMid?.tematica, "Fútbol");
  assert.equal(futbolMid?.id, "f-4");
});

test("Casino: no repite dentro de la categoría y reinicia solo la categoría agotada", () => {
  const bank = makeCategorizedBank([
    { tematica: "Fútbol", ids: ["f-0", "f-1"] },
    { tematica: "Anime", ids: ["a-0", "a-1"] },
  ]);
  const payload = newPayload();

  assert.equal(pickCasinoQuestion(bank, payload, seqRng([0.999, 0]))?.id, "a-0");
  assert.equal(pickCasinoQuestion(bank, payload, seqRng([0.999, 0]))?.id, "a-1");

  // Anime agotada: se reinicia solo Anime (sin tocar el historial de Fútbol).
  assert.equal(pickCasinoQuestion(bank, payload, seqRng([0.999, 0]))?.id, "a-0");
  assert.deepEqual(payload.usedQuestionIds, ["a-0"]);

  // Fútbol se mantiene elegible y tampoco repite hasta agotarse.
  assert.equal(pickCasinoQuestion(bank, payload, seqRng([0, 0.999]))?.id, "f-1");
  assert.equal(pickCasinoQuestion(bank, payload, seqRng([0, 0.999]))?.id, "f-0");
  assert.equal(pickCasinoQuestion(bank, payload, seqRng([0, 0.999]))?.id, "f-1");
  assert.deepEqual(payload.usedQuestionIds, ["a-0", "f-1"]);
});

/* ------------------------------------------------------------------ */
/*  Sesión y podio                                                    */
/* ------------------------------------------------------------------ */

test("Sesión: 100 WC, rondas = repeticiones y todos juegan una vez por ronda", () => {
  const payload = createCasinoPayload(["a", "b", "c"], 2);
  assert.equal(payload.totalRounds, 2);
  assert.equal(payload.roundIndex, 0);
  for (const id of ["a", "b", "c"]) {
    assert.equal(payload.coinsByPlayer[id], 100);
  }

  const bank = makeBank();
  assert.equal(beginCasinoRound(payload, ["a", "b", "c"], 0, constRng(0)), true);
  assert.equal(payload.phase, "voting");
  assert.equal(payload.turnOrder.length, 3);
  assert.equal(new Set(payload.turnOrder).size, 3);

  // Todos votan 21 Preguntas: gana por mayoría y lo juegan los 3, uno por vez.
  for (const id of ["a", "b", "c"]) {
    const vote = submitCasinoVote(payload, id, "veintiuna", ["a", "b", "c"]);
    assert.equal(vote.ok, true);
  }
  const resolved = resolveCasinoVoting(payload, ["a", "b", "c"], bank, constRng(0.5));
  assert.equal(resolved.ok, true);
  assert.equal(payload.roundSubgame, "veintiuna");

  for (let index = 0; index < 3; index++) {
    const attempt = startCasinoAttempt(payload, index, bank, constRng(0.5));
    assert.equal(attempt.ok, true);
    if (!attempt.ok) continue;
    assert.equal(attempt.kind, "question");
    assert.equal(payload.subgame, "veintiuna");
    assert.equal(payload.roundSubgame, "veintiuna");
    assert.equal(payload.activePlayerId, payload.turnOrder[index]);
    assert.deepEqual(payload.veintiunaCards, []);
    assert.equal(payload.phase, "question");
  }

  // La ronda 2 rearranca con votación nueva y las monedas se conservan.
  assert.equal(beginCasinoRound(payload, ["a", "b", "c"], 1, constRng(0)), true);
  assert.equal(payload.roundIndex, 1);
  assert.equal(payload.phase, "voting");
  assert.equal(payload.roundSubgame, undefined);
  assert.deepEqual(payload.votes, {});

  const podium = buildCasinoPodium(
    { a: 80, b: 250, c: 30 },
    [
      { session_id: "a", nickname: "A", avatar_id: "1" },
      { session_id: "b", nickname: "B", avatar_id: "2" },
      { session_id: "c", nickname: "C", avatar_id: "3" },
    ]
  );
  assert.deepEqual(
    podium.map((entry) => [entry.session_id, entry.wc, entry.rank]),
    [
      ["b", 250, 1],
      ["a", 80, 2],
      ["c", 30, 3],
    ]
  );
});
