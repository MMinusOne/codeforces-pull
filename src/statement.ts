import { DOMParser } from 'linkedom';

export function selectStatement(html: string, url: URL) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const challenge = /just a moment|attention required|verify you are human/i.test(
    document.querySelector('title')?.textContent ?? '',
  ) || Boolean(document.querySelector('#challenge-form, #cf-challenge-running'));
  const statement = document.querySelector('.problem-statement');
  if (challenge || !statement?.textContent?.trim()) return { problemHTML: null, challenge };

  for (const node of statement.querySelectorAll('script, iframe, object, embed, base, link, form')) node.remove();
  for (const element of [statement, ...statement.querySelectorAll('*')]) {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name) || ['srcdoc', 'srcset'].includes(attribute.name)) {
        element.removeAttribute(attribute.name);
      }
    }
    for (const key of ['href', 'src', 'xlink:href']) {
      const value = element.getAttribute(key);
      if (!value || value.startsWith('#')) continue;
      try {
        const absolute = new URL(value, url);
        if (['http:', 'https:'].includes(absolute.protocol)) element.setAttribute(key, absolute.href);
        else element.removeAttribute(key);
      } catch {
        element.removeAttribute(key);
      }
    }
  }
  return { problemHTML: statement.outerHTML, challenge: false };
}
