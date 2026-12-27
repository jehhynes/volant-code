/**
 * index.html with the language `web.language` chose, so the page knows it before it draws, and whether the server is a build from source, whose
 * page offers the pseudo-language.
 */
export function withLanguage<T extends { body: Buffer | string }>(asset: T | null, language: string, preview: boolean): T | null {
  return asset === null ? null : { ...asset, body: String(asset.body).replace('{{language}}', () => `<meta name="volant-language" content="${language}"${preview ? ' data-preview' : ''}>`) };
}
