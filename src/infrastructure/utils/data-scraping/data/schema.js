/**
 * JSON Schema for one generated AlgoSense problem object.
 * generatedProblemData.js exports an array of objects matching this contract.
 *
 * Generation rules that also require source review:
 * - Preserve the source slug and partition every source topic slug exactly once
 *   across primary_topics and secondary_topics. Never invent topic slugs.
 * - Read the matching AlgoMonster or GeeksForGeeks article for every expected
 *   approach. Do not invent citations or substitute a related problem.
 * - Select the article's optimal applicable approach using the local statement
 *   and constraints. Explain relevant assumptions and time/space tradeoffs.
 *   If no matching article can be verified, report the problem as unresolved.
 * - Use exactly one expected approach first, followed by any genuinely distinct,
 *   useful alternatives in preference order. A single approach is sufficient.
 * - Use as many steps, edge cases, tradeoffs, and evaluation criteria as needed
 *   for completeness. Do not pad arrays or split one idea to meet a quota.
 * - Evaluate correctness, valid efficiency tradeoffs, constraint handling, and
 *   relevant boundary behavior with observable, problem-specific criteria.
 *   Accept other correct algorithms that satisfy the actual constraints.
 *
 * sources is generation provenance. The current API/DAO does not retain this
 * field; keep it in generated artifacts for review.
 * The skill's validator loads this contract directly and checks source slugs
 * and topic assignments separately.
 */

const nonEmptyString = { type: "string", pattern: "\\S" };

const stringList = (description, minItems = 0) => ({
  type: "array",
  description,
  items: nonEmptyString,
  minItems,
  uniqueItems: true,
});

const approachProperties = {
  type: nonEmptyString,
  primary_technique: {
    ...nonEmptyString,
    description: "The specific algorithm or technique used by this approach.",
  },
  time_complexity: {
    ...nonEmptyString,
    description: "State asymptotic time, define variables, and qualify bounds where relevant.",
  },
  space_complexity: {
    ...nonEmptyString,
    description: "State auxiliary space and whether recursion or output storage is included.",
  },
  req_or_constraints: {
    ...nonEmptyString,
    description: "State applicable input constraints and any additional assumptions or limitations.",
  },
  steps: stringList("Ordered, concrete steps sufficient to implement the algorithm.", 1),
  explanation: {
    ...nonEmptyString,
    description: "Explain why the algorithm is correct, including its invariant or key argument.",
  },
  pros: stringList("Meaningful advantages for this problem; omit filler."),
  cons: stringList("Meaningful limitations for this problem; an empty list is allowed."),
  edge_cases: {
    type: "array",
    description: "Distinct cases allowed by the problem, including expected behavior and why each matters.",
    minItems: 1,
    uniqueItems: true,
    items: {
      type: "object",
      additionalProperties: false,
      required: ["case", "importance"],
      properties: {
        case: nonEmptyString,
        importance: { enum: ["critical", "high", "medium", "low"] },
      },
    },
  },
};

const requiredApproachFields = Object.keys(approachProperties);

const sourceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["provider", "url", "approach_name", "selection_reason"],
  properties: {
    provider: { enum: ["AlgoMonster", "GeeksForGeeks"] },
    url: {
      ...nonEmptyString,
      description: "Direct HTTPS URL of the article actually read for this exact problem.",
    },
    approach_name: {
      ...nonEmptyString,
      description: "The algorithm or approach identified in the referenced article.",
    },
    selection_reason: {
      ...nonEmptyString,
      description: "Why this sourced approach is optimal for the local constraints; explain source disagreements if any.",
    },
  },
  oneOf: [
    {
      properties: {
        provider: { const: "AlgoMonster" },
        url: { type: "string", pattern: "^https://(www\\.)?algo\\.monster/[^\\s?#]+(?:[?#][^\\s]*)?$" },
      },
    },
    {
      properties: {
        provider: { const: "GeeksForGeeks" },
        url: { type: "string", pattern: "^https://(www\\.)?geeksforgeeks\\.org/[^\\s?#]+(?:[?#][^\\s]*)?$" },
      },
    },
  ],
};

export default {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Generated AlgoSense Problem",
  type: "object",
  additionalProperties: false,
  required: [
    "problem_slug",
    "primary_topics",
    "secondary_topics",
    "approaches",
    "evaluation_criteria",
  ],
  properties: {
    problem_slug: {
      ...nonEmptyString,
      description: "Exact slug from this problem's source record.",
    },
    primary_topics: stringList("Source topic slugs central to the solution; nonempty when the source has topics."),
    secondary_topics: stringList("Remaining supporting source topic slugs; may be empty."),
    approaches: {
      type: "array",
      description: "One sourced expected approach first, then zero or more distinct alternatives.",
      minItems: 1,
      uniqueItems: true,
      prefixItems: [
        {
          type: "object",
          additionalProperties: false,
          required: [...requiredApproachFields, "sources"],
          properties: {
            ...approachProperties,
            type: { const: "Expected Approach" },
            sources: {
              type: "array",
              minItems: 1,
              uniqueItems: true,
              items: sourceSchema,
            },
          },
        },
      ],
      items: {
        type: "object",
        additionalProperties: false,
        required: requiredApproachFields,
        properties: {
          ...approachProperties,
          type: {
            ...nonEmptyString,
            not: { const: "Expected Approach" },
            description: "A descriptive name for this distinct alternative algorithm.",
          },
        },
      },
    },
    evaluation_criteria: stringList(
      "Observable, problem-specific correctness and efficiency checks. Describe required behavior rather than prescribing a single implementation.",
      1,
    ),
  },
};
