import { escapeHtml } from './utils.js';

export const icon = (name, size = 17) => `<svg class="ico ico-${name}" width="${size}" height="${size}" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;

export function tool(action, name, title, attrs = '') {
  return `<button type="button" class="tool" data-action="${action}" aria-label="${escapeHtml(title)}" title="${escapeHtml(title)}" ${attrs}>${icon(name)}</button>`;
}
