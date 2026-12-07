(() => {
  function matchesProject(report, project) {
    if (!project) return false;
    if (report.workspace_sha256) return project.identity === report.workspace_sha256;
    return project.label === report.workspace;
  }

  async function sourcePosition(source, digest, line) {
    if (!Number.isSafeInteger(line) || line < 1 || !/^[a-f0-9]{64}$/.test(digest || '')) return null;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    const actual = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== digest) return null;
    const lines = source.split(/\r\n|\r|\n/);
    if (line > lines.length) return null;
    let start = 0;
    for (let index = 0; index < line - 1; index++) start += lines[index].length + 1;
    return { start, end: start + lines[line - 1].length };
  }

  const api = Object.freeze({ matchesProject, sourcePosition });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.prismReportNavigation = api;
})();
