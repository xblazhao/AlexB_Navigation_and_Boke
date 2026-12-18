/** 按浏览器与 Node.js 两个目标构建，文件名须与 Java 资源加载路径一致。 */
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';

/** 从配置文件位置解析构建入口，避免依赖执行命令时的工作目录。 */
const entry = (name: string) => fileURLToPath(new URL('./src/' + name, import.meta.url));

/** 生成 Java JAR 中使用的浏览器脚本和可独立运行的 Vue 渲染进程。 */
export default defineConfig(({mode}) => {
  // 客户端和渲染进程使用不同的目标平台与模块格式。
  const server = mode === 'server';
  if (server) return {
    ssr: {noExternal: true},
    build: {
      ssr: entry('server.ts'),
      outDir: 'dist/vue',
      target: 'node22',
      minify: true,
      rollupOptions: {output: {format: 'cjs', entryFileNames: 'render.cjs'}}
    }
  };
  // 各脚本独立执行，保留主题首屏和页面水合之后的加载顺序。
  const interactions = ['theme.ts', 'hero-background.js', 'site.js', 'motion.js',
    'reading-list.js', 'editor.js', 'editorial.js'];
  const browserEntries = Object.fromEntries(interactions.map(file => [file.split('.')[0], entry('interactions/' + file)]));
  return {
    build: {
      outDir: 'dist/static/blog',
      target: 'es2022',
      rollupOptions: {
        input: {'vue-pages': entry('browser.ts'), 'watch-player': entry('watch-player.ts'), ...browserEntries},
        output: {entryFileNames: '[name].js'}
      }
    }
  };
});
