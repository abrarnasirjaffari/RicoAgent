#!/usr/bin/env node
/**
 * Fetches GitHub contributors for this repository and updates the
 * <!-- CONTRIBUTORS:START --> ... <!-- CONTRIBUTORS:END --> block in README.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const REPO = process.env.GITHUB_REPOSITORY || "abrarnasirjaffari/RicoAgent";
const TOKEN = process.env.GITHUB_TOKEN || "";
const README_PATH = path.join(process.cwd(), "README.md");
const START_MARKER = "<!-- CONTRIBUTORS:START -->";
const END_MARKER = "<!-- CONTRIBUTORS:END -->";
const PER_ROW = 6;

async function fetchContributors() {
  const contributors = [];
  let page = 1;

  while (true) {
    const url = `https://api.github.com/repos/${REPO}/contributors?per_page=100&page=${page}`;
    const headers = {
      Accept: "application/vnd.github+json",
      "User-Agent": "RicoAgent-Contributors-Updater",
    };
    if (TOKEN) {
      headers.Authorization = `Bearer ${TOKEN}`;
    }

    let res = await fetch(url, { headers });
    if (res.status === 401 && TOKEN) {
      delete headers.Authorization;
      res = await fetch(url, { headers });
    }
    if (!res.ok) {
      throw new Error(`GitHub API error (${res.status}): ${await res.text()}`);
    }

    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    for (const user of batch) {
      if (!user || user.type === "Bot" || !user.login) continue;
      if (user.login.endsWith("[bot]")) continue;
      contributors.push({
        login: user.login,
        htmlUrl: user.html_url,
        avatarUrl: `${user.avatar_url}${user.avatar_url.includes("?") ? "&" : "?"}s=100`,
      });
    }

    if (batch.length < 100) break;
    page += 1;
  }

  return contributors;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderTable(contributors) {
  if (contributors.length === 0) {
    return "No contributors found yet.";
  }

  const rows = [];
  for (let i = 0; i < contributors.length; i += PER_ROW) {
    const chunk = contributors.slice(i, i + PER_ROW);
    const cells = chunk
      .map((c) => {
        const login = escapeHtml(c.login);
        const url = escapeHtml(c.htmlUrl);
        const avatar = escapeHtml(c.avatarUrl);
        return [
          `    <td align="center" valign="top" width="120">`,
          `      <a href="${url}">`,
          `        <img src="${avatar}" width="64" height="64" alt="${login}" /><br />`,
          `        <sub><b>@${login}</b></sub>`,
          `      </a>`,
          `    </td>`,
        ].join("\n");
      })
      .join("\n");
    rows.push(`  <tr>\n${cells}\n  </tr>`);
  }

  return `<table>\n${rows.join("\n")}\n</table>`;
}

async function main() {
  const readme = readFileSync(README_PATH, "utf8");
  const startIdx = readme.indexOf(START_MARKER);
  const endIdx = readme.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(`Missing ${START_MARKER} / ${END_MARKER} markers in README.md`);
  }

  const contributors = await fetchContributors();
  const table = renderTable(contributors);

  const before = readme.slice(0, startIdx + START_MARKER.length);
  const after = readme.slice(endIdx);
  const updated = `${before}\n${table}\n${after}`;

  if (updated !== readme) {
    writeFileSync(README_PATH, updated, "utf8");
    console.log(`Updated README.md with ${contributors.length} contributor(s).`);
  } else {
    console.log(`README.md contributors section is already up to date (${contributors.length} contributor(s)).`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
