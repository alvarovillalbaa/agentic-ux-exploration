export type PromptField = { label: string; value: string; placeholder?: string };

export function promptFields(text: string): PromptField[] {
  const match = /^(schedule|book|remind me to|create a task to|compare|plan)\s+(.+)/is.exec(text.trim());
  if (!match) return [];
  const [, verb, detail] = match;
  if (/^compare$/i.test(verb)) {
    const [first, second = ''] = detail.split(/\s+(?:vs\.?|versus|and)\s+/i, 2);
    return [{ label: 'First option', value: first }, { label: 'Second option', value: second, placeholder: 'Add an alternative' }];
  }
  if (/^plan$/i.test(verb)) return [
    { label: 'Goal', value: detail }, { label: 'Constraint', value: '', placeholder: 'Time, budget, or scope' },
  ];
  const timing = /\b(?:today|tomorrow|next\s+\w+|at\s+\d|on\s+\w+day)\b.*$/i.exec(detail);
  const subject = timing?.index === undefined ? detail : detail.slice(0, timing.index).trim();
  return [
    { label: /^(schedule|book)$/i.test(verb) ? 'Event' : 'Task', value: subject || detail },
    { label: 'When', value: timing?.[0] ?? '', placeholder: 'Add a time or date' },
  ];
}
