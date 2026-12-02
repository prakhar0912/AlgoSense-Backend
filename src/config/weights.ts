export const weights = {
  elo_k_weight: 24,
  numberOfAttemptsModifier: {
    0: 1,
    1: 0.5,
    2: 0.15,
    maxNumber: 3,
    maxValue: 0.01
  },
  totalScoreWeights: {
    approach_score: 0.45,
    edge_case_score: 0.35,
    consistency_score: 0.20
  },
  approachScoreWeights: {
    max: 100,
    optimal: 100,
    correct: 75,
    partially_correct: 50,
    incorrect: 0,
  },
  edgeCaseImportanceWeights: {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  },
  edgeCaseCoverageWeights: {
    correct: 1,
    partial: 0.6,
    incorrect: 0.2,
    missing: 0
  },
  problemDifficultyWeights: {
    easy: 20,
    medium: 40,
    hard: 75,
    expert: 100,
  }
}

