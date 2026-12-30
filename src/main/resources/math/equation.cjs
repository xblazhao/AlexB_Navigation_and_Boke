// 与 KaTeX 的 CommonJS 构建拼接。只处理公式，标准输出每行返回一条结果。
const lines = require('node:readline').createInterface({input: process.stdin, terminal: false});
lines.on('line', line => {
  try {
    const {equation, display} = JSON.parse(line);
    const result = module.exports.renderToString(equation, {
      displayMode: display, output: 'mathml', trust: false, throwOnError: true, maxExpand: 250
    });
    const html = result.slice(result.indexOf('<math '), result.lastIndexOf('</math>') + 7);
    process.stdout.write(JSON.stringify({html}) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({error: error.message}) + '\n');
  }
});
