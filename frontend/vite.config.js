import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
import sirv from 'sirv';
import {readFileSync} from 'node:fs';
import {gateway} from './server/gateway.js';

/** 页面入口由 Vite 编译，离线阅读和后台旧控件依赖的脚本沿用固定地址。 */
export default defineConfig(({mode}) => {
    const testing = mode === 'component-test';
    const scripts = ['theme','hero-background','motion','site','reading-list','editor','editorial'];
    const entries = Object.fromEntries(scripts.map(name => [name, 'src/interactions/' + name + '.js']));
    return {
        plugins: [vue({template:{transformAssetUrls:false}}), {
            name: 'blog-api',
            configureServer(server) {
                const legacy = sirv('dist', {dev: true});
                server.middlewares.use((req, res, next) => {
                    if (req.url.startsWith('/static/blog/') && req.url.split('?')[0].endsWith('.js')) {
                        return legacy(req, res, next);
                    }
                    next();
                });
                server.middlewares.use(gateway(async url =>
                    server.transformIndexHtml(url, readFileSync('index.html', 'utf8'))));
            },
            configurePreviewServer(server) {
                const html = readFileSync('dist/index.html', 'utf8');
                server.middlewares.use(gateway(() => html));
            }
        }],
        build: testing ? {
            outDir: '../target/frontend-tests', emptyOutDir: true, copyPublicDir: false,
            lib: {entry:'test/component.js', formats:['es'], fileName: () => 'component.mjs'},
            minify: false
        } : {
            target: 'es2022',
            rollupOptions: {
                input: {index: 'index.html', ...entries},
                output: {entryFileNames: chunk => chunk.name === 'index'
                    ? 'assets/[name]-[hash].js' : 'static/blog/[name].js'}
            }
        }
    };
});
