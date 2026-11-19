import unirest from 'unirest';

import rankings from './rankings.json' with { type: 'json' };
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Recreate __dirname functionality for ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
let fetchReq = async (title, rank) => {
  console.log(title, rank)
  try {
    var result = await unirest('POST', 'https://leetcode.com/graphql/')
      .headers({
        'Content-Type': 'application/json',
      })
      .send(JSON.stringify({
        query: `query questionContent($titleSlug: String!) {
  question(titleSlug: $titleSlug) {
    title
    content
    hints
    difficulty
    categoryTitle
    similarQuestionList {
        titleSlug
    }
    topicTags {
      name
      slug
    }
    exampleTestcaseList
  }
}`,
        variables: { "titleSlug": `${title}` }
      }))
    let data = JSON.parse(result.raw_body);

    if (typeof data?.data != 'object') {
      throw new Error("Failed to get data from " + title)
    }

    console.log("Got: " + title)

    const res = data.data.question
    const Problem = {
      title: res.title,
      description: res.content,
      rating: rank,
      slug: title,
      hints: res.hints,
      topics: res.topicTags.map(el => el.slug),
      difficulty: res.difficulty,
      similar_problems: res.similarQuestionList.map(el => el.titleSlug)
    }

    return Problem
  }
  catch (e) {
    console.error("Failed to fetch " + title)
    throw new Error("Failed to fetch " + title, "\n" + e);
  }

}


async function saveFile(content, fileName) {
  try {
    const filePath = path.join(__dirname, 'data', fileName);

    const toJson = JSON.stringify(content, null, 2)
    await writeFile(filePath, toJson, 'utf8');
  } catch (err) {

    console.error('Error writing file:', err);
  }
}



let completeQuestionBank = []
let errors = []

let runner = async () => {
  for (let i = 0; i < 100; i++) {
    try {
      completeQuestionBank.push(await fetchReq(rankings[i].Slug, rankings[i].Rating))
    }
    catch (e) {
      errors.push(rankings[i].Slug)
    }

  }
}

await runner()
await saveFile(completeQuestionBank, 'data1.json')
await saveFile({ errors }, 'error1.json')



