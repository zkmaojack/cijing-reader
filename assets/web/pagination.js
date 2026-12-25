// Shared by the WebView and the standalone HTML printed by Chromium.
function paginateArticle(root) {
  const template = root.querySelector(".preview-page");
  const paragraphs = Array.from(template.children);
  root.replaceChildren();
  let page, bottom;
  function nextPage() {
    page = template.cloneNode(false);
    root.append(page);
    bottom = page.getBoundingClientRect().bottom - parseFloat(getComputedStyle(page).paddingBottom) - 1;
  }
  nextPage();
  const capacity = bottom - page.getBoundingClientRect().top - parseFloat(getComputedStyle(page).paddingTop);
  let forced = false;
  for (let line of paragraphs) {
    if (line.hasAttribute("data-page-break")) {
      forced = true;
      continue;
    }
    if (forced && page.childElementCount) nextPage();
    forced = false;
    page.append(line);
    const rect = line.getBoundingClientRect();
    if (rect.bottom <= bottom) continue;
    if (rect.height <= capacity && line.previousElementSibling) {
      nextPage();
      page.append(line);
      continue;
    }
    // Each child is a token. Keep ruby and its base together across pages.
    while (line.getBoundingClientRect().bottom > bottom) {
      const tokens = Array.from(line.childNodes);
      let low = 0, high = tokens.length;
      while (low + 1 < high) {
        const mid = (low + high) >> 1;
        line.replaceChildren(...tokens.slice(0, mid));
        if (line.getBoundingClientRect().bottom <= bottom) low = mid;
        else high = mid;
      }
      if (!low && !line.previousElementSibling) low = 1;
      if (low) line.replaceChildren(...tokens.slice(0, low));
      else line.remove();
      if (low >= tokens.length) break;
      const tail = line.cloneNode(false);
      tail.replaceChildren(...tokens.slice(low));
      nextPage();
      page.append(tail);
      line = tail;
    }
  }
  return Array.from(root.children);
}
