import { defineCollection, reference, z } from 'astro:content';

const articles = defineCollection({
  type: 'content',
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      // Optional override for the <title> tag only (Seo.astro) -- the
      // on-page <h1> always renders the real `title` above, unchanged.
      // Only needed when `title` itself is long enough that appending
      // "| Mindtivate" pushes the <title> tag past ~60 characters (the
      // point search engines start truncating it in results) -- see
      // ArticleLayout.astro.
      seoTitle: z.string().optional(),
      description: z.string(),
      pubDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(),
      category: z.enum(['Body', 'Food', 'Mind', 'Hormones', 'Love', 'Beauty', 'Sleep', 'Life Stages']),
      heroImage: image().optional(),
      heroImageAlt: z.string().optional(),
      // Set only when heroImage is a real photo sourced from Pexels/
      // Unsplash rather than Poe-generated — see
      // scripts/lib/stockphotos.mjs and ArticleLayout.astro's credit
      // line. Unsplash's API terms require this attribution; Pexels'
      // don't, but the same fields render for both.
      heroImageSource: z.enum(['Pexels', 'Unsplash']).optional(),
      heroImagePhotographer: z.string().optional(),
      heroImagePhotographerUrl: z.string().url().optional(),
      heroImageSourceUrl: z.string().url().optional(),
      status: z.enum(['draft', 'in-review', 'published']).default('draft'),
      draft: z.boolean().default(true),
      author: reference('authors').optional(),
      sourceSubreddit: z.string().optional(),
      sourceThreadUrl: z.string().url().optional(),
      featuredProducts: z.array(reference('products')).default([]),
      pinterestPinUrl: z.string().url().optional(),
      redditCommentUrl: z.string().url().optional(),
      youtubeShortUrl: z.string().url().optional(),
      // Set once the "new article" newsletter broadcast has gone out for
      // this article (see scripts/pipeline/7-newsletter-broadcast.mjs and
      // find-un-newslettered-articles.mjs) -- its absence is what marks an
      // article as still needing one.
      newsletterSentAt: z.coerce.date().optional(),
      tags: z.array(z.string()).default([]),
    }),
});

const products = defineCollection({
  type: 'content',
  schema: ({ image }) =>
    z.object({
      name: z.string(),
      category: z.enum(['Equipment', 'Apparel', 'Supplement', 'App / Program', 'Book', 'Wearable']),
      image: image().optional(),
      shortPitch: z.string(),
      affiliateProgram: z.string().optional(),
      affiliateStatus: z
        .enum(['not-applied', 'applied', 'approved', 'rejected', 'active'])
        .default('not-applied'),
      affiliateUrl: z.string().url().optional(),
      disclosureRequired: z.boolean().default(true),
      problemSolved: z.string().optional(),
    }),
});

const authors = defineCollection({
  type: 'content',
  schema: ({ image }) =>
    z.object({
      name: z.string(),
      role: z.string().optional(),
      bio: z.string().optional(),
      avatar: image().optional(),
    }),
});

export const collections = { articles, products, authors };
