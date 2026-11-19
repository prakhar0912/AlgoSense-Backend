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

type OpenRouterResponse = OpenRouterErrorBody & {
  choices?: Array<{
    message?: {
      content?: string | null
    }
  }>
}

export class OpenRouterError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly status?: number,
    public readonly retryAfterMs?: number
  ) {
    super(message)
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
  console.log("Request Started")
  let response: Response
  try {
    response = await fetch('https://openrouter.ai/api/v1/chat/completions',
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

  const rawBody = await response.text()

  let data: OpenRouterResponse | undefined
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      data = parsed as OpenRouterResponse
    }
  }
  catch {
    console.log('hehe')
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
  console.log("Response from OpenRouter Request: ", body)

  return data
}

function parseCompletion<T>(response: OpenRouterResponse): T {
  const content = response.choices?.[0]?.message?.content
  console.dir("Success: ", response)

  if (typeof content !== 'string') {
    throw new OpenRouterError(
      'OpenRouter response did not contain message content',
      true,
    )
  }

  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Completion JSON is not an object')
    }
    return parsed as T
  }
  catch {
    throw new OpenRouterError(
      'OpenRouter returned invalid completion JSON',
      true,
    )
  }
}


const edgeCaseSystemPromptCreator = (problem: Problem, approachString: string) => {
  const approachArray = problem.approaches.filter((obj) => {
    if (typeof obj.primary_technique === 'string') {
      return obj.primary_technique === approachString
    }
    else {
      return obj.type === approachString
    }
  })

  const approach = approachArray[0]
  if (!approach) {
    return null
  }
  let systemPrompt = `
You are acting as a senior software engineer conducting a technical interview.

Your task is NOT to judge writing quality.

Instead evaluate to what degree does the user's explanation satisfy the mentioned edge cases.

Only use information present in the explanation.

Do not infer missing algorithm steps.

When uncertain, choose the lower rating.

Return JSON only.

Never invent approaches, edge cases, or concepts that are not provided in the enum or system prompt.

Problem: ${problem.title}

Expected Approach:
- Technique: ${typeof approach.primary_technique === 'string' ? approach.primary_technique : approach.type}
- Time Complexity: ${approach.time_complexity}
- Space Complexity: ${approach.space_complexity}
- Requirements or Constraints: ${approach.req_or_constraints}
- Steps
${approach.steps.map((step) => ` - ${step}`).join('\n')}
- Explanation of Why this works: ${approach.explanation}
- Edge cases to consider:
${approach.edge_cases?.map((edge_case) => ` - ${edge_case.case}`).join('\n')}`

  return { systemPrompt, edgeCases: approach.edge_cases }
}


const systemPromptCreator = (problem: Problem) => {
  type approach = Problem['approaches'][number]
  let expectedApproach: approach | undefined | null;
  let otherApproaches: approach[] = []

  let approachesStrings: string[] = []
  let edgeCases: { approach: string, description: string, importance: "critical" | "high" | "medium" | "low" }[] = []
  problem.approaches.forEach((approach) => {

    if (approach.edge_cases && approach.edge_cases.length >= 1) {
      for (const edgeCase of approach.edge_cases) {
        edgeCases.push({
          description: edgeCase.case,
          importance: edgeCase.importance,
          approach: approach.type
        })
      }
    }
    if (approach && typeof approach === "object" && 'primary_technique' in approach && typeof approach.primary_technique == "string") {
      expectedApproach = approach
      approachesStrings.push(approach.primary_technique)
    }
    else {
      otherApproaches.push(approach)
      approachesStrings.push(approach.type)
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
    edge_cases,
  } = expectedApproach


  if (edge_cases && edge_cases.length >= 1 && primary_technique) {
    for (const edgeCase of edge_cases) {
      edgeCases.push({
        description: edgeCase.case,
        importance: edgeCase.importance,
        approach: primary_technique
      })
    }
  }


  let systemPrompt = `
You are acting as a senior software engineer conducting a technical interview.

Your task is NOT to judge writing quality.

Instead evaluate whether the user's explanation would successfully solve the problem.

Only use information present in the explanation.

Do not infer missing algorithm steps.

When uncertain, choose the lower rating.

Return JSON only.

Never invent approaches, edge cases, or concepts that are not provided in the enum or system prompt.

Problem: ${problem.title}

Expected Approach:
- Primary Technique: ${primary_technique}
- Time Complexity: ${time_complexity}
- Space Complexity: ${space_complexity}
- Requirements or Constraints: ${req_or_constraints}
- Steps
${steps.map((step) => ` - ${step}`).join('\n')}
- Explanation of Why this works: ${explanation}
- Edge cases to consider:
${edge_cases?.map((edge_case) => ` - ${edge_case.case}`).join('\n')}

Other Approaches:
${otherApproaches.map((approach) => {
    return `- Type: ${approach.type}
- Time Complexity: ${approach.time_complexity}
- Space Complexity: ${approach.space_complexity}
- Requirements or Constraints: ${approach.req_or_constraints}
- Steps:
${approach.steps.map(step => `  - ${step}`).join('\n')}
${approach.edge_cases ? "Edge Cases to consider:\n" + approach.edge_cases.map((edge_case) => ` - ${edge_case.case}`).join('\n') : ""}
`}).join('\n\n')}
- When evaluating the user's explanation, consider the following factors:
${problem.evaluation_criteria.map(c => `  - ${c}`).join('\n')}`

  return {
    systemPrompt,
    approachesStrings,
    edgeCases
  }
}

export default async (problem: Problem, userInput: string, signal?: AbortSignal): Promise<ModelResponse> => {

  let { systemPrompt, approachesStrings, edgeCases } = systemPromptCreator(problem)
  const models = [...new Set(['nvidia/nemotron-3.5-rerank-8b:free', 'nvidia/nemotron-3.5-lightning:free', 'nvidia/nemotron-3-ultra-550b-a55b:free',])]

  console.log(systemPrompt)

  if (keys.load_test_parameters.load_testing) {
    console.log("in test")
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

  const data = await requestOpenRouter({
    models: models,
    messages: [
      {
        role: "system",
        content: systemPrompt
      }, {
        role: "user",
        content: "Users Explanation: " + userInput
      }
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'DSA Evaluation Result',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            user_explanation_identified_apporach: {
              type: 'string',
              description: "Identify the single algorithmic approach that best matches the user's explanation. Select exactly one value from the enum. Prefer the expected optimal approach when the explanation clearly describes it. If the explanation is ambiguous, choose the closest matching approach from the enum. Never invent a new approach.",
              enum: approachesStrings,
            },
            user_explanation_rating: {
              type: 'string',
              description: "Evaluate the user's explanation against the expected solution. Choose 'optimal' if the explanation correctly describes the expected optimal algorithm. Choose 'correct' if the algorithm would solve the problem correctly but is less efficient than the optimal solution. Choose 'partially_correct' if the explanation contains the core idea but has omissions or logical flaws that would fail some valid test cases. Choose 'incorrect' if the proposed algorithm would not correctly solve the problem.",
              enum: ["optimal", "correct", "partially_correct", "incorrect"]
            },
            user_explanation_pass: {
              type: 'boolean',
              description:
                "Return true if the user's explanation would reasonably pass a technical interview for this problem. An explanation passes if its algorithm is classified as 'optimal' or 'correct'. Return false otherwise.",
              enum: [true, false],
            },
            missing_points_in_user_explanation: {
              type: 'string',
              description:
                "Summarize the important concepts, algorithm steps, assumptions, complexity analysis, or edge cases that are missing or insufficiently explained. Return an empty string if nothing important is missing.",
            },
          },
          required: ['user_explanation_identified_apporach', 'user_explanation_rating', 'user_explanation_pass', 'missing_points_in_user_explanation'],
          additionalProperties: false,
        },
      },
    },
  }, signal)

  const modelResp = parseCompletion<ModelResponse>(data)

  const identifiedApproach = edgeCaseSystemPromptCreator(problem, modelResp.user_explanation_identified_apporach)

  if (!identifiedApproach) {
    return { ...modelResp, edge_cases: [] }
  }

  let identifiedEdgeCases = identifiedApproach.edgeCases
  let identifiedApproachSystemPrompt = identifiedApproach.systemPrompt

  if (!identifiedEdgeCases || !identifiedApproach) {
    return { ...modelResp, edge_cases: [] }
  }


  let schema = {
    type: 'object',
    properties: {} as never,
    required: [] as string[],
    additionalProperties: false,
  }

  let finalEdgeCaseData: {
    case: string, importance: "critical" | "high" | "medium" | "low", tag?: string, coverage: "correct" | "partial" | "incorrect" | "missing"
  }[] | [] = []

  for (let i = 0; i < identifiedEdgeCases.length; i++) {
    if (!identifiedEdgeCases[i]?.case) {
      continue
    }

    let tag = `edge_case_${i}_coverage`
    finalEdgeCaseData.push({ ...identifiedEdgeCases[i], tag } as never)
    schema.required.push(tag)
    schema.properties[tag] = {
      type: 'string',
      enum: [
        "correct",
        "partial",
        "incorrect",
        "missing"
      ],
      description:
        `Compare the user's explanation against this expected edge case: "${identifiedEdgeCases[i]?.case}" . Choose 'correct' if it is explicitly and correctly addressed. Choose 'partial' if it is mentioned but lacks important details. Choose 'incorrect' if the explanation would fail or mishandle this edge case. Choose 'missing' if the edge case is not mentioned.`,
    } as never
  }


  //TODO: Add validation for each OpenRouter Request
  const edgeCaseRawData = await requestOpenRouter({
    models: models,
    messages: [
      {
        role: "system",
        content: identifiedApproachSystemPrompt
      }, {
        role: "user",
        content: "Users Explanation: " + userInput
      }
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'DSA Edge Case Analyser',
        strict: true,
        schema: schema
      },
    },
  }, signal)
  const edgeCaseData = parseCompletion<Record<string, unknown>>(edgeCaseRawData)

  for (const [key, value] of Object.entries(edgeCaseData)) {
    for (const edgeCase of finalEdgeCaseData) {
      if (edgeCase.tag === key) {
        edgeCase.coverage = value as "correct" | "partial" | "incorrect" | "missing"
      }
    }
  }

  const constructedModelResponse: ModelResponse = { ...modelResp, edge_cases: finalEdgeCaseData }
  return constructedModelResponse
}

