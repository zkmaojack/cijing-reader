// 在页面内执行，只读取几何信息。
window.__pan = {
  frame: () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
  async slider(end) {
    const s = $("#panSlider");
    s.value = end === "right" ? s.max : 0;
    s.dispatchEvent(new Event("input"));
    await this.frame();
  },
  measure(side) {
    const canvas = $("#previewCanvas"), cr = canvas.getBoundingClientRect();
    const clip = { left: cr.left + canvas.clientLeft, top: cr.top + canvas.clientTop };
    clip.right = clip.left + canvas.clientWidth; clip.bottom = clip.top + canvas.clientHeight;
    const n = x => Math.round(x * 100) / 100;
    let clippedRuns = 0, totalRuns = 0, contentOverflow = 0, worst = 0, sample = null, hit = null;
    let textLeft = Infinity, textRight = -Infinity;
    const kinds = { word: 0, ipa: 0, zh: 0, other: 0 };
    const papers = $$("#previewCanvas .preview-page").map(page => {
      const p = page.getBoundingClientRect(), f = page.parentElement.getBoundingClientRect();
      const css = getComputedStyle(page), scale = state.displayScale;
      const inner = [p.left + parseFloat(css.paddingLeft) * scale, p.right - parseFloat(css.paddingRight) * scale];
      const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (!node.data.trim()) continue;
        // 去掉首尾空白，避免行末悬挂空格造成误报。
        const range = document.createRange();
        range.setStart(node, node.data.length - node.data.trimStart().length);
        range.setEnd(node, node.data.trimEnd().length);
        for (const r of range.getClientRects()) {
          if (r.width < 0.5) continue;
          totalRuns++;
          textLeft = Math.min(textLeft, r.left); textRight = Math.max(textRight, r.right);
          if (r.left < inner[0] - 1 || r.right > inner[1] + 1) contentOverflow++;
          // 外框始终裁切；画布边界只要求当前一端可见。
          const cut = Math.max(f.left - r.left, r.right - f.right,
            side === "left" ? clip.left - r.left : r.right - clip.right);
          if (cut > 1) {
            clippedRuns++;
            const parent = node.parentElement;
            kinds[parent.closest(".preview-ipa") ? "ipa" : parent.closest(".preview-zh") ? "zh" : parent.closest(".preview-base") ? "word" : "other"]++;
            if (cut > worst) { worst = cut; sample = node.data.trim().slice(0, 40); }
          }
          const y = (r.top + r.bottom) / 2;
          if (y > Math.max(0, clip.top) + 2 && y < Math.min(innerHeight, clip.bottom) - 2) {
            const x = side === "left" ? r.left + 2 : r.right - 2;
            if (!hit || (side === "left" ? x < hit.x : x > hit.x)) hit = { x, y, text: node.data.trim().slice(0, 40), page };
          }
        }
      }
      return { paper: [n(p.left), n(p.right)], frame: [n(f.left), n(f.right)], width: n(p.width) };
    });
    if (hit) {
      hit.visible = hit.page.contains(document.elementFromPoint(hit.x, hit.y));
      hit = { x: n(hit.x), y: n(hit.y), text: hit.text, visible: hit.visible };
    }
    const first = papers[0];
    const errors = [];
    for (const q of papers) {
      if (q.paper[0] < q.frame[0] - 1 || q.paper[1] > q.frame[1] + 1) { errors.push("paper-outside-frame"); break; }
    }
    if (Math.abs(first.paper[0] - first.frame[0]) > 1) errors.push("paper-offset-in-frame");
    if (side === "left" && first.paper[0] < clip.left - 1) errors.push("left-edge-unreachable");
    if (side === "right" && Math.min(first.paper[1], first.frame[1]) > clip.right + 1) errors.push("right-edge-unreachable");
    if (clippedRuns) errors.push("text-clipped");
    if (!hit) errors.push("no-hit-sample"); else if (!hit.visible) errors.push("edge-word-not-hittable");
    return { side, scale: n(state.displayScale), canvas: [n(clip.left), n(clip.right)], ...first,
      offset: n(first.paper[0] - first.frame[0]), cutRight: n(first.paper[1] - first.frame[1]),
      gapRight: n(clip.right - first.frame[1]), text: [n(textLeft), n(textRight)],
      scrollLeft: n(canvas.scrollLeft), limit: canvas.scrollWidth - canvas.clientWidth,
      rightDisabled: $("#panRight").disabled, leftDisabled: $("#panLeft").disabled,
      pages: papers.length, totalRuns, clippedRuns, kinds, worst: n(worst), sample, contentOverflow, hit, errors };
  },
  signature() {
    return $$("#previewCanvas .preview-page").map(p => Array.from(p.querySelectorAll(".preview-base"),
      w => w.textContent + "@" + w.offsetLeft + "," + w.offsetTop).join("|") + "#" + p.textContent.length).join("\n");
  },
  payload: () => JSON.stringify(requestPayload($("#article").value)),
};
true;
