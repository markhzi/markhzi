// Reads the public contribution calendar of config.username and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('GITHUB_TOKEN is not set, so nothing was fetched. The streak card will use sample data unless profile/data/github.json already exists.');
  process.exit(0);
}

const endpoint = process.env.GITHUB_GRAPHQL_URL || 'https://api.github.com/graphql';
const { username } = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'));

async function gql(query, variables) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${body.slice(0, 300)}`);
  const { data, errors } = JSON.parse(body);
  if (errors?.length) throw new Error(`GitHub API error: ${errors.map((e) => e.message).join('; ')}`);
  return data;
}

const { user } = await gql(
  `query ($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login: username },
);
if (!user) throw new Error(`GitHub user "${username}" was not found.`);

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const calendar = user.contributionsCollection.contributionCalendar;
const result = {
  username,
  calendar: {
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS[d.contributionLevel] })),
    ),
  },
};

await mkdir(new URL('./data/', import.meta.url), { recursive: true });
await writeFile(new URL('./data/github.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(`Saved profile/data/github.json: ${calendar.totalContributions} contributions in the past year.`);
