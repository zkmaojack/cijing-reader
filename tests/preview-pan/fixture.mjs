// 自编测试文章，不含用户内容。
const long = "The extraordinarily knowledgeable archaeologist enthusiastically photographed magnificent prehistoric sculptures while international representatives systematically investigated environmental responsibilities throughout the Mediterranean neighbourhood";
const paragraphs = [];
for (let i = 1; i <= 9; i++) {
  paragraphs.push(`${i} ${long}, and the ancient turtles glittered near lighthouse.`);
  paragraphs.push(`Unquestionably, straightforward communication encourages interdisciplinary collaboration ${i}; nevertheless misunderstandings occasionally accumulate until everybody finally acknowledges glittered lighthouse.`);
}
paragraphs.splice(6, 0, "[[分页]]");
export const title = "Preview Pan Regression";
export const article = paragraphs.join("\n");
