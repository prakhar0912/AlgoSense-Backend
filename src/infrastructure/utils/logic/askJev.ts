import type { Problem } from '../../../entities/index.js';
import type { ModelResponse } from '../../../interfaces/index.js';
import keys from "../../../config/app.js"



type OpenRouterErrorBody = {
  error?: {
    code?: number | string;
    message?: string;
    metadata?: {
      reason?: string;
      limit_source?: string;
    };
  };
};

interface ChoiceObj {
  choice: string | undefined | null,
  probabilities: Record<string, string> | null | undefined,
  confidence: number | undefined | null
}

interface ScoreObj {
  score: number | undefined | null
  probabilities: Record<string, string> | null | undefined,
  confidence: number | undefined | null
  legend: Record<string, string> | undefined | null
}

interface EdgeCase {
  case: string,
  importance: "critical" | "high" | "medium" | "low",
  tag: string,
  coverage: "correct" | "partial" | "incorrect" | "missing"
}

type OpenRouterResponse = OpenRouterErrorBody & {
  answers: {
    approaches?: ChoiceObj,
    quality_rating?: ScoreObj
  }
}


export class OpenRouterError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly status?: number,
    public readonly retryAfterMs?: number
  ) {
    super(message)
    console.log(message)
    this.name = 'OpenRouterError'
  }
}

export class OpenRouterRateLimitError extends OpenRouterError {
  constructor(
    message: string,
    retryAfterMs?: number,
    status = 429
  ) {
    super(message, true, status, retryAfterMs)
    this.name = 'OpenRouterRateLimitError'
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined

  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1_000)
  }

  const date = Date.parse(value)
  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now())
  }

  return undefined
}

async function requestOpenRouter(body: unknown, signal?: AbortSignal): Promise<OpenRouterResponse> {
  let response: Response
  try {
    response = await fetch('https://openrouter.ai/api/alpha/decisions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keys.open_router_key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: signal ?? null,
      },
    )
  }
  catch (error) {
    if (signal?.aborted) {
      throw error
    }
    throw new OpenRouterError('Unable to connect to OpenRouter', true)
  }


  let data: OpenRouterResponse | undefined
  try {
    const parsed: unknown = await response.json()
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      data = parsed as OpenRouterResponse
    }
  }
  catch {
    // HTTP status classification below still applies when the body is malformed.
  }

  const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
  const bodyStatus = typeof data?.error?.code === 'number'
    ? data.error.code
    : response.status

  if (!response.ok || data?.error) {
    console.error("Error: ", data?.error)
    const message = data?.error?.message ?? `OpenRouter request failed with status ${response.status}`

    if (bodyStatus === 429) {
      throw new OpenRouterRateLimitError(message, retryAfterMs, bodyStatus)
    }

    if (bodyStatus === 402 && data?.error?.metadata?.reason === 'in_flight_budget_exhausted') {
      throw new OpenRouterRateLimitError(message, retryAfterMs, bodyStatus)
    }

    const retryableStatuses = new Set([
      408,
      500,
      502,
      503,
      524,
      529,
    ])

    throw new OpenRouterError(
      message,
      retryableStatuses.has(bodyStatus),
      bodyStatus,
      retryAfterMs,
    )
  }

  if (!data) {
    throw new OpenRouterError(
      `OpenRouter returned malformed JSON with status ${response.status}`,
      true,
      response.status,
    )
  }

  return data
}


const buildApproachPrompt = (approach: Problem['approaches'][number], prompt: string) => {
  return `${approach.steps.map((step) => ` - ${step}`).join('\n')}
- Explanation of Why this works: ${approach.explanation}`
  //   return `
  // ${prompt}
  // - Technique: ${typeof approach.primary_technique === 'string' ? approach.primary_technique : approach.type}
  // - Time Complexity: ${approach.time_complexity}
  // - Space Complexity: ${approach.space_complexity}
  // - Requirements or Constraints: ${approach.req_or_constraints}
  // - Steps
  // ${approach.steps.map((step) => ` - ${step}`).join('\n')}
  // - Explanation of Why this works: ${approach.explanation}
  //   `
}


const systemPromptCreator = (problem: Problem, userInput: string) => {
  type approach = Problem['approaches'][number]
  let expectedApproach: approach | undefined | null;
  let otherApproaches: approach[] = []

  let initialApproaches: Record<string, string> = {}
  const qualityApproaches: Record<string, string> = {}
  let edgeCases: Record<string, Array<EdgeCase>> = {}

  problem.approaches.forEach((approach) => {


    if (approach.edge_cases && approach.edge_cases.length >= 1) {
      const approachString = typeof approach.primary_technique === 'string' ? approach.primary_technique : approach.type
      edgeCases[approachString] = approach.edge_cases.reduce<Array<EdgeCase>>((acc, ec, i) => {
        acc.push(
          {
            case: ec.case,
            importance: ec.importance,
            tag: `edge_case_${i}`,
            coverage: "partial"
          }
        )
        return acc
      }, [])
    }

    if (approach && typeof approach === "object" && 'primary_technique' in approach && typeof approach.primary_technique == "string") {
      expectedApproach = approach
      initialApproaches[approach.primary_technique] = buildApproachPrompt(approach, "When User Explanation follows:")
      qualityApproaches[approach.primary_technique] = buildApproachPrompt(approach, "")
    }
    else {
      otherApproaches.push(approach)
      initialApproaches[approach.type] = buildApproachPrompt(approach, "When User Explanation follows:")
      qualityApproaches[approach.type] = buildApproachPrompt(approach, "")
    }

  })

  if (!expectedApproach) {
    throw new Error("No expected approach in the problem")
  }

  const {
    primary_technique,
    time_complexity,
    space_complexity,
    req_or_constraints,
    steps,
    explanation,
  } = expectedApproach



  let state = `
Problem: ${problem.title}

Expected Approach:
- Primary Technique: ${primary_technique}
- Time Complexity: ${time_complexity}
- Space Complexity: ${space_complexity}
- Requirements or Constraints: ${req_or_constraints}
- Steps
${steps.map((step) => ` - ${step}`).join('\n')}
- Explanation of Why this works: ${explanation}

Other Approaches:
${otherApproaches.map((approach) => {
    return `- Type: ${approach.type}
- Time Complexity: ${approach.time_complexity}
- Space Complexity: ${approach.space_complexity}
- Requirements or Constraints: ${approach.req_or_constraints}
- Steps:
${approach.steps.map(step => `  - ${step}`).join('\n')}`
  }).join('\n\n')}`

  const body = {
    state,
    "questions": {
      "approaches": {
        "type": "choice",
        "instructions": `Which approach does this user's explanation follow: ${userInput}`,
        "criteria": {
          ...initialApproaches
        }
      }
    }
  }

  return {
    body,
    edgeCases,
    qualityApproaches,
  }
}


const parseChoiceResponse = (choiceObj: ChoiceObj | undefined, options: Array<string>): string => {
  if (!choiceObj) {
    throw new OpenRouterError(
      'OpenRouter returned no choice data',
      true,
    )
  }

  const conf = choiceObj.confidence
  const choice = choiceObj.choice
  if (!conf) {
    throw new OpenRouterError(
      'OpenRouter returned invalid confidence',
      true,
    )
  }

  if (!choice) {
    throw new OpenRouterError(
      'OpenRouter returned no choice',
      true,
    )
  }

  if (conf < 0.85) {
    throw new OpenRouterError(
      'Open Router response confidence below 0.85. Retrying...',
      true,
    )
  }

  if (!options.includes(choice)) {
    throw new OpenRouterError(
      'OpenRouter returned invalid a choice not present in the possibilities of choices',
      true,
    )
  }

  return choice
}


const parseScoreResponse = (scoreObj: ScoreObj | undefined, legend: Array<string>) => {

  if (!scoreObj) {
    throw new OpenRouterError(
      'Open Router approach score response empty. Retrying...',
      true,
    )
  }


  const score = scoreObj.score
  const conf = scoreObj.confidence
  if (!score || !conf) {
    throw new OpenRouterError(
      'Open Router approach score response without score or confidence. Retrying...',
      true,
    )
  }
  // if (conf < 0.85) {
  //   throw new OpenRouterError(
  //     'Open Router response confidence below 0.85. Retrying...',
  //     true,
  //   )
  // }
  return legend[Math.round(score)]
}


export default async (problem: Problem, userInput: string, signal?: AbortSignal): Promise<ModelResponse> => {

  let { body, edgeCases, qualityApproaches } = systemPromptCreator(problem, userInput)
  const models = 'perplexity/pplx-decider-flash-v1.3:free'


  if (keys.load_test_parameters.load_testing) {
    return {
      user_explanation_identified_apporach: 'Removal Simulation by Character',
      user_explanation_rating: 'correct',
      user_explanation_pass: true,
      missing_points_in_user_explanation: 'none',
      edge_cases: [
        {
          case: 'Deleting from a character that appears once removes that character from the remaining set entirely.',
          importance: 'high',
          tag: 'edge_case_0_coverage',
          coverage: 'partial'
        },
        {
          case: 'Multiple characters share the same count, so only one of them may be a valid deletion source.',
          importance: 'medium',
          tag: 'edge_case_1_coverage',
          coverage: 'missing'
        },
        {
          case: 'No simulated deletion produces uniform non-zero frequencies.',
          importance: 'high',
          tag: 'edge_case_2_coverage',
          coverage: 'missing'
        }
      ]
    }
  }

  const approachChoiceResponse = await requestOpenRouter({
    model: models,
    ...body
  }, signal)


  const identifiedApproach = parseChoiceResponse(approachChoiceResponse.answers?.approaches, Object.keys(qualityApproaches))

  // console.log(identifiedApproach)

  const qualityBody = {
    state: `${qualityApproaches[identifiedApproach]}`,
    questions: {
      quality_rating: {
        type: "score",
        instructions: `Does the below explanation match the steps in the state?\n${userInput}`,
        criteria: [
          "Full Match without missing steps",
          "Mostly Match with a few steps missing",
          "Few Steps Match with most steps missing",
          "No steps Match"
        ]
      }
    },
  }


  const approachScoreResponse = await requestOpenRouter({
    model: models,
    ...qualityBody
  }, signal)

  console.log(approachScoreResponse.answers.quality_rating)

  const approachScoreString = parseScoreResponse(approachScoreResponse.answers.quality_rating, ["optimal", "correct", "partially_correct", "incorrect"]) as "optimal" | "correct" | "partially_correct" | "incorrect"

  type EdgeCaseQuestion = {
    type: 'score'
    instructions: string
    criteria: string[]
  }

  const currentECs = edgeCases[identifiedApproach] ?? []

  const edgeCaseScoreBody = currentECs.reduce<Record<string, EdgeCaseQuestion>>((acc, ec) => {
    acc[ec.tag] = {
      type: "score",
      instructions: `Does the user explanation mention and handle this edge case: ${ec.case}`,
      criteria: [
        "Edge case not mentioned and not handled",
        "Edge case mentined but incorrectly handled",
        "Edge case mentioned and partially handled",
        "Edge case mentioned and fully handled"
      ]
    }
    return acc
  }, {})

  const edgeCaseBody = {
    state: userInput,
    questions: {
      ...edgeCaseScoreBody
    },
  }


  const edgeCasesResponse = await requestOpenRouter({
    model: models,
    ...edgeCaseBody
  }, signal)

  const edgeCaseScoreResponses = edgeCasesResponse.answers as Record<string, ScoreObj>

  // console.log(edgeCaseScoreResponses)

  for (const [key, val] of Object.entries(edgeCaseScoreResponses)) {
    const value = parseScoreResponse(val, ["missing", "incorrect", "partial", "correct"])
    for (const edgeCase of currentECs) {
      if (edgeCase.tag === key) {
        edgeCase.coverage = value as "missing" | "incorrect" | "partial" | "correct"
      }
    }
  }




  const constructedModelResponse: ModelResponse = {
    user_explanation_identified_apporach: identifiedApproach,
    user_explanation_rating: approachScoreString,
    user_explanation_pass: approachScoreString === "optimal" || approachScoreString === "correct" ? true : false,
    missing_points_in_user_explanation: "",
    edge_cases: currentECs
  }
  // console.log(constructedModelResponse)
  return constructedModelResponse
}
//
// const problem = {
//   id: '019fdb6b-fd03-703f-9dbc-f188468925a7',
//   title: 'Remove Letter To Equalize Frequency',
//   description: '<p>You are given a <strong>0-indexed</strong> string\n' +
//     '<code>word</code>, consisting of lowercase English letters. You need to select <strong>one</strong> index and <strong>remove</strong> the letter at that index from\n' +
//     '<code>word</code> so that the <strong>frequency</strong> of every letter present in <code>word</code> is equal.</p><p>Return<em> </em><code>true</code><em> if it is possible to remove one letter so that the frequency of all letters in </em><code>word</code><em> are equal, and </em><code>false</code><em> otherwise</em>.</p><p><strong>Note:</strong></p><ul><li>The <b>frequency</b> of a letter <code>x</code> is the number of times it occurs in the string.</li><li>You <strong>must</strong> remove exactly one letter and cannot choose to do nothing.</li></ul><p>&nbsp;</p><p><strong class=\example\">Example 1:</strong></p><pre><strong>Input:</strong> word = &quot;abcc&quot;<strong>Output:</strong> true<strong>Explanation:</strong> Select index 3 and delete it: word becomes &quot;abc&quot; and each character has a frequency of 1.</pre><p><strong class=\\"example\\">Example 2:</strong></p><pre><strong>Input:</strong> word = &quot;aazz&quot;<strong>Output:</strong> false<strong>Explanation:</strong> We must delete a character, so either the frequency of &quot;a&quot; is 1 and the frequency of &quot;z&quot; is 2, or vice versa. It is impossible to make all present letters have equal frequency.</pre><p>&nbsp;</p><p><strong>Constraints:</strong></p><ul><li><code>2\n' +
//     '&lt;= word.length &lt;= 100</code></li><li><code>word</code> consists of lowercase English letters only.</li></ul>',
//   rating: 1648.3540381514,
//   slug: 'remove-letter-to-equalize-frequency',
//   hints: [
//     'Brute force all letters that could be removed.',
//     'Use a frequency array of size 26.'
//   ],
//   primary_topics: ['hashTable'],
//   secondary_topics: ['string', 'counting'],
//   difficulty: 'easy',
//   approaches: [
//     {
//       type: 'Expected Approach',
//       primary_technique: 'Frequency counting with case analysis',
//       time_complexity: 'O(n)',
//       space_complexity: 'O(1)',
//       req_or_constraints: 'Assume lowercase English letters so a fixed-size frequency table is enough.',
//       steps: ["Count how many times each of the 26 letters appears in the word.", "Build the multiset of non-zero frequencies because only letters still present after deletion must match.", "Check whether removing one occurrence from a letter with frequency 1 would leave all remaining non-zero frequencies equal.", "Check whether reducing exactly one higher frequency by 1 would make it match the common frequency of the other letters.", "Return true when one of those cases works; otherwise return false."],
//       explanation: 'Only one deletion is allowed, so the final valid configuration must come from either deleting an entire singleton letter or decreasing one oversized frequency by exactly one. Counting frequencies first exposes both possibilities without trying every index explicitly.',
//       edge_cases: [{ "case": "The word already has all equal frequencies but still requires deleting one character, which may break equality unless one letter disappears cleanly.", "importance": "critical" }, { "case": "Only one distinct character is present, so deleting one occurrence still leaves all present letters with equal frequency.", "importance": "high" }, { "case": "One letter has frequency exactly one while all other present letters share a larger equal frequency.", "importance": "high" }]
//     },
//     {
//       type: 'Removal Simulation by Character',
//       time_complexity: 'O(n + A^2)',
//       space_complexity: 'O(1)',
//       req_or_constraints: 'Efficient when the alphabet size A is fixed and small.',
//       steps: ["Count frequencies for each character.", "For every letter with non-zero frequency, temporarily decrease its count by one.", "Check whether all remaining non-zero counts are identical, then restore the count.", "Return true as soon as one simulated deletion succeed."],
//       explanation: 'Every valid answer corresponds to deleting one occurrence from some character class. Simulating one removal per distinct character covers all meaningful outcomes without iterating over every index in the string.',
//       edge_cases: [{ "case": "Deleting from a character that appears once removes that character from the remaining set entirely.", "importance": "high" }, { "case": "Multiple characters share the same count, so only one of them may be a valid deletion source.", "importance": "medium" }, { "case": "No simulated deletion produces uniform non-zero frequencies.", "importance": "high" }]
//     },
//     {
//       type: 'Brute Force by Index Removal',
//       time_complexity: 'O(n^2)',
//       space_complexity: 'O(n)',
//       req_or_constraints: 'Acceptable only because the input length is at most 100.',
//       steps: ["Try deleting each index in the word one at a time.", "Build the resulting string after that deletion.", "Recount the frequencies of the remaining characters.", "Check whether every present character now has the same frequency."],
//       explanation: 'Deleting each possible index directly mirrors the problem statement. If any resulting string has uniform frequencies among its present letters, the answer is true.',
//       edge_cases: [{ "case": "Different indices of the same letter can lead to the same frequency outcome.", "importance": "medium" }, { "case": "A short word may become a single-character string after deletion.", "importance": "medium" }, { "case": "The only valid deletion may be near the end of the string, so early exit is not guaranteed.", "importance": "low" }]
//     }
//   ],
//   evaluation_criteria: [
//     'Correctness: Check that the solution enforces exactly one deletion and compares only non-zero remaining frequencies.',
//     'Completeness: Check that it handles both deleting a singleton letter and reducing one oversized frequency by one.',
//     'Clarity: Check that the frequency logic and acceptance conditions are explained in plain language.',
//     'Alignment: Check that the approach stays tied to lowercase-letter counting rather than unrelated string transformations.',
//     'Edge Cases: Check words with one distinct letter, already-uniform counts, and one outlier frequency.',
//     'Missed Points: Check whether the answer forgets that removing a letter can eliminate that character entirely from the remaining set.',
//     'Overall Understanding: Judge whether the reasoning identifies the limited ways one deletion can make all present frequencies equal.'
//   ],
//   similar_problems: [
//     'maximum-equal-frequency',
//     'minimum-deletions-to-make-character-frequencies-unique'
//   ],
//   deleted_at: null
// } as unknown as Problem
//
// const userInput = "Create a frequency map of every letter that occurs in the string. Then iteratively go through every keys value and for a given key reduce it's value by exactly 1 and then check if all the values in the map are equal. If they are we have found the character that is extra. if not then move ahead to the next key and reduce the value of that and check again if all the values of the map are the same. Edge cases: Reducing a frequency to 0 removes that letter from consideration."
//
// await askJev(problem, userInput)
