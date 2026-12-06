export function outcomeDetails(value) {
  return [value.operation, value.sourceState, value.transport ? `запрос ${value.transport}` : null,
    value.task ? `задача ${value.task}` : null,
    value.activationIssues ? 'SAP сообщил об ошибках активации' : null].filter(Boolean).join(' · ')
}

export function taskCloseMarkdown(record) {
  const title = record.issue ? `SAP-задача ${record.issue}` : 'Итог SAP-задачи'
  const worktree = record.worktree.replace(/[\r\n]+/g, ' ')
  return [
    `# ${title}`, '',
    `- Рабочее дерево: ${worktree}`, `- Система и мандант: ${record.system}/${record.client}`,
    `- Итог сохранён: ${record.closedAt}`, '',
    ...record.outcomes.map((value) =>
      `- ${[value.object, outcomeDetails(value)].join(' · ').replace(/[\r\n]+/g, ' ')}. ${value.operation ?
        'Операция подтверждена.' : 'Исходник, синтаксис и CTS подтверждены.'}`),
    ''
  ].join('\n')
}
