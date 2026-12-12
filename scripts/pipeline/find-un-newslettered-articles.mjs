#!/usr/bin/env node
// Prints the slug of every published article with no newsletterSentAt
// yet, one per line. Used by newsletter-auto-send.yml to find which
// articles still need their "new article" email sent -- see
// 7-newsletter-broadcast.mjs's --auto-send mode.

import { readdirSync, readFileSync } from 'node:fs';
import { readFrontmatter } from '../lib/frontmatter.mjs';

const ARTICLES_DIR = 'src/content/articles';

for (const file of readdirSync(ARTICLES_DIR)) {
  if (!file.endsWith('.md')) continue;
  const slug = file.replace(/\.md$/, '');
  const { data } = readFrontmatter(readFileSync(`${ARTICLES_DIR}/${file}`, 'utf8'));
  if (data.status === 'published' && !data.newsletterSentAt) {
    console.log(slug);
  }
}
