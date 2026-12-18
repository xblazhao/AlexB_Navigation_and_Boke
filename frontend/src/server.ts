/** Node.js 渲染入口。逐行处理 Java 发来的页面或公式请求，标准输出只写协议响应。 */
import readline from 'node:readline';
import * as Vue from 'vue';
import {renderToString} from 'vue/server-renderer';
import {renderToString as renderEquation} from 'katex';
import {createBlogApp, type PageModel} from './vue-model';

/** Java 发送的单行请求只包含页面渲染或 MathML 转换之一。 */
type RenderRequest =
  | { equation: string; display: boolean }
  | { model: PageModel; templates: Record<string, string> };

/** 将 Java 发送的一条 JSON 消息转换为页面 HTML 或公式片段。 */
async function processLine(line: string): Promise<string> {
  // Java 在同一进程内串行读取响应，约定一行 JSON 对应一个结果。
  const request: RenderRequest = JSON.parse(line);
  if ('equation' in request) {
    // Markdown 正文由用户输入，关闭可信命令并限制宏展开次数。
    const rendered = renderEquation(request.equation, {
      displayMode: request.display, output: 'mathml', trust: false,
      throwOnError: true, maxExpand: 250
    });
    return rendered.slice(rendered.indexOf('<math '), rendered.lastIndexOf('</math>') + '</math>'.length);
  }
  return renderToString(createBlogApp(Vue, request.model, request.templates, true));
}

/** 保持工作进程接收请求，单条渲染失败按协议返回错误。 */
async function processInput(): Promise<void> {
  for await (const line of readline.createInterface({input: process.stdin, terminal: false})) {
    try {
      process.stdout.write(JSON.stringify({html: await processLine(line)}) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({error: error instanceof Error ? error.message : String(error)}) + '\n');
    }
  }
}

// 仅进程级 I/O 异常走标准错误，避免污染 Java 解析的响应流。
processInput().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
