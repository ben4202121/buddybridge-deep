import * as path from 'path';
import { splitCommand } from '../src/bridges/deep/cli';
import {
    parseDshVersion,
    parseVersionTriple,
    isBundleAcpVersion,
    buildProfilePackageJson,
    buildPatchYml,
    computeProfilePaths,
    computeAcpCommand,
    resolveExecTarget,
    runBackendSetup,
    ACP_APP_BUNDLE,
    BASE_BUNDLE,
    MIN_BUNDLE_DSH_VERSION,
    PROFILE_NAME,
    DEFAULT_MODEL,
    DEFAULT_PROVIDER,
} from '../src/backend/setup';
import type { SetupContext, SetupOptions, SetupResult, SpawnResult } from '../src/backend/setup';

// ==================== 内存 Mock 上下文 ====================

interface MockState {
    files: Map<string, string>;
    dshPath: string | null;
    envDshHome?: string;
    dshVersionOutput: string;
    versionExit: number;
    dumpExit: number;
    dumpStdout: string;
    dumpStderr: string;
    /** profile 目录 mkdir 返回 false */
    failMkdir: boolean;
    /** 命中这些规范化路径的 writeFile 将返回 false（模拟权限/锁失败）。 */
    failWritePaths?: string[];
    execCalls: Array<{ program: string; args: string[]; cwd?: string }>;
    stepLog: Array<{ name: string; status: string; detail?: string }>;
}

function norm(p: string): string {
    return path.normalize(p).toLowerCase();
}

const NPM_CMD = 'C:/fake/npm/npm.cmd';
const NPM_CLI_ENTRY = 'C:/fake/npm/node_modules/npm/bin/npm-cli.js';
const DSH_SHIM_ENTRY = 'C:/fake/npm/node_modules/@deepseek-ai/dsh/lib/bin.js';

/** dump-config 成功时的典型输出（树里含 ACP bundle 与文件工具） */
const DUMP_OK = [
    "# == @deepseek-ai/dsh-base",
    "  name: '@deepseek-ai/dsh-tool-fs'",
    "  name: '@deepseek-ai/dsh-tool-pwsh'",
    '  name: ' + `'${ACP_APP_BUNDLE}'`,
    '',
].join('\n');

function createMockContext(init: Partial<MockState> = {}): { ctx: SetupContext; state: MockState } {
    const state: MockState = {
        files: new Map(),
        dshPath: 'C:/fake/npm/dsh.cmd',
        envDshHome: undefined,
        dshVersionOutput: 'dsh 0.2.0-rc.2\n',
        versionExit: 0,
        dumpExit: 0,
        dumpStdout: DUMP_OK,
        dumpStderr: '',
        failMkdir: false,
        execCalls: [],
        stepLog: [],
        ...init,
    };
    const home = 'C:/Users/fake';

    const ctx: SetupContext = {
        homeDir: () => home,
        env: (name: string) => (name === 'DSH_HOME' ? state.envDshHome : undefined),
        exists: (p: string) => state.files.has(norm(p)),
        readFile: (p: string) => state.files.get(norm(p)) ?? null,
        writeFile: (p: string, content: string) => {
            if (state.failWritePaths?.some(f => norm(p) === norm(f))) return false;
            state.files.set(norm(p), content);
            return true;
        },
        mkdir: (p: string) => {
            if (state.failMkdir) return false;
            state.files.set(norm(path.join(p, '.marker')), '');
            return true;
        },
        exec: async (program: string, args: string[]): Promise<SpawnResult> => {
            state.execCalls.push({ program, args });
            if (program === 'node' && args[0] === NPM_CLI_ENTRY && args[1] === 'install') {
                const pkg = args[args.length - 1];
                if (pkg === '@deepseek-ai/dsh' || pkg.startsWith('@deepseek-ai/dsh@')) {
                    state.dshPath = 'C:/fake/npm/dsh.cmd';
                }
                return { code: 0, stdout: '', stderr: '' };
            }
            if (args.includes('--version')) {
                return { code: state.versionExit, stdout: state.dshVersionOutput, stderr: '' };
            }
            if (args.includes('--dump-config')) {
                return { code: state.dumpExit, stdout: state.dumpStdout, stderr: state.dumpStderr };
            }
            return { code: 0, stdout: '', stderr: '' };
        },
        resolveExecutable: (program: string) => {
            if (program === 'dsh') return state.dshPath;
            if (program === 'node') return 'node';
            if (program === 'npm') return NPM_CMD;
            return null;
        },
        resolveShimTarget: (shimPath: string) => {
            const n = path.normalize(shimPath).toLowerCase();
            if (n === path.normalize(NPM_CMD).toLowerCase()) return NPM_CLI_ENTRY;
            if (n === path.normalize('C:/fake/npm/dsh.cmd').toLowerCase()) return DSH_SHIM_ENTRY;
            return null;
        },
    };

    return { ctx, state };
}

type MockHarness = ReturnType<typeof createMockContext> & { withOpts(o: SetupOptions): SetupOptions };
function harness(init: Partial<MockState> = {}): MockHarness {
    const { ctx, state } = createMockContext(init);
    const withOpts = (o: SetupOptions): SetupOptions => ({
        ...o,
        onStep: (name, status, detail) => {
            state.stepLog.push({ name, status, detail });
            o.onStep?.(name, status, detail);
        },
    });
    return { ctx, state, withOpts } as MockHarness;
}

// ==================== 纯函数 ====================

describe('parseDshVersion', () => {
    it('extracts semver from dsh output', () => {
        expect(parseDshVersion('dsh 0.2.0-rc.2\n')).toBe('0.2.0-rc.2');
        expect(parseDshVersion('@deepseek-ai/dsh/0.4.0')).toBe('0.4.0');
    });
    it('returns unknown when no version', () => {
        expect(parseDshVersion('')).toBe('unknown');
        expect(parseDshVersion('dsh')).toBe('unknown');
    });
});

describe('parseVersionTriple', () => {
    it('parses numeric triples and ignores prerelease suffix', () => {
        expect(parseVersionTriple('0.2.0-rc.2')).toEqual([0, 2, 0]);
        expect(parseVersionTriple('0.4.0')).toEqual([0, 4, 0]);
        expect(parseVersionTriple('12.3.4-beta.1')).toEqual([12, 3, 4]);
    });
    it('returns null for unknown/garbage', () => {
        expect(parseVersionTriple('unknown')).toBeNull();
        expect(parseVersionTriple('')).toBeNull();
        expect(parseVersionTriple(null)).toBeNull();
    });
});

describe('isBundleAcpVersion', () => {
    it('accepts 0.2.0 and above (prerelease counts for the same triple)', () => {
        expect(isBundleAcpVersion('0.2.0')).toBe(true);
        expect(isBundleAcpVersion('0.2.0-rc.2')).toBe(true);
        expect(isBundleAcpVersion('0.4.0-rc.1')).toBe(true);
        expect(isBundleAcpVersion('0.10.0')).toBe(true);
    });
    it('rejects the 0.1.x era and unknown versions', () => {
        expect(isBundleAcpVersion('0.1.1-rc.2')).toBe(false);
        expect(isBundleAcpVersion('0.1.0-rc.7')).toBe(false);
        expect(isBundleAcpVersion('unknown')).toBe(false);
        expect(isBundleAcpVersion(undefined)).toBe(false);
    });
    it('pins the documented minimum', () => {
        expect(MIN_BUNDLE_DSH_VERSION).toBe('0.2.0');
    });
});

describe('buildProfilePackageJson', () => {
    it('declares the base and acp-app bundles and nothing else', () => {
        const raw = buildProfilePackageJson();
        const parsed = JSON.parse(raw) as {
            name: string;
            private: boolean;
            dsh: { profile: { bundles: string[] } };
            dependencies?: unknown;
        };
        expect(parsed.name).toBe(`dsh-profile-${PROFILE_NAME}`);
        expect(parsed.private).toBe(true);
        expect(parsed.dsh.profile.bundles).toEqual([BASE_BUNDLE, ACP_APP_BUNDLE]);
        // bundle 由 dsh 安装锚点解析：不能再写 dependencies（那正是旧版要 pnpm install 的原因）
        expect(parsed.dependencies).toBeUndefined();
    });
    it('emits UTF-8 without BOM (BOM breaks dsh JSON.parse)', () => {
        expect(buildProfilePackageJson().startsWith('\uFEFF')).toBe(false);
    });
});

describe('buildPatchYml', () => {
    it('only overrides the acp provider/model', () => {
        const y = buildPatchYml({ model: 'deepseek-v4-flash', provider: 'deepseek-official' });
        expect(y).toContain('- id: acp');
        expect(y).toContain('provider: deepseek-official');
        expect(y).toContain('model: deepseek-v4-flash');
    });
    it('does not hand-mount tools (they come from the bundles)', () => {
        const y = buildPatchYml({ model: 'm', provider: 'p' });
        expect(y).not.toContain('tool-fs');
        expect(y).not.toContain('tool-pwsh');
        expect(y).not.toContain('sandbox');
        expect(y).not.toContain('acp-demo');
        expect(y).not.toContain('!!js');
    });
});

describe('computeProfilePaths', () => {
    it('defaults to ~/.dsh/profiles/acp', () => {
        const p = computeProfilePaths('C:/Users/x');
        expect(p.dshHome).toBe(path.join('C:/Users/x', '.dsh'));
        expect(p.profileDir).toBe(path.join('C:/Users/x', '.dsh', 'profiles', PROFILE_NAME));
        expect(p.cordisPath).toBe(path.join(p.profileDir, 'cordis.yml'));
        expect(p.packageJsonPath).toBe(path.join(p.profileDir, 'package.json'));
        expect(p.patchPath).toBe(path.join(p.profileDir, 'cordis.patch.yml'));
    });
    it('honors DSH_HOME', () => {
        const p = computeProfilePaths('C:/Users/x', 'D:/dsh-home');
        expect(p.dshHome).toBe('D:/dsh-home');
        expect(p.profileDir).toBe(path.join('D:/dsh-home', 'profiles', PROFILE_NAME));
    });
});

describe('computeAcpCommand', () => {
    it('returns the official profile entry', () => {
        const cmd = computeAcpCommand();
        expect(cmd).toBe('dsh --profile acp');
        // 插件用 splitCommand 切分，必须是 program=dsh + 两个参数
        const { program, args } = splitCommand(cmd);
        expect(program).toBe('dsh');
        expect(args).toEqual(['--profile', 'acp']);
    });
});

// ==================== runBackendSetup 编排 ====================

describe('runBackendSetup', () => {
    it('happy path writes bundle profile + patch and verifies the tree', async () => {
        const h = harness();
        const res: SetupResult = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(true);
        expect(res.error).toBeUndefined();
        expect(res.acpCommand).toBe('dsh --profile acp');

        const paths = computeProfilePaths(h.ctx.homeDir(), h.ctx.env('DSH_HOME'));
        const pkgRaw = h.state.files.get(norm(paths.packageJsonPath));
        expect(pkgRaw).toBeDefined();
        expect(JSON.parse(pkgRaw!).dsh.profile.bundles).toEqual([BASE_BUNDLE, ACP_APP_BUNDLE]);
        const patch = h.state.files.get(norm(paths.patchPath));
        expect(patch).toContain('provider: deepseek-official');
        expect(patch).toContain('model: deepseek-v4-flash');

        const names = res.steps.map(s => s.name);
        expect(names).toContain('检测 dsh');
        expect(names).toContain('校验 dsh 版本');
        expect(names).toContain('准备 profile 目录');
        expect(names).toContain('写入 profile package.json');
        expect(names).toContain('写入 cordis.patch.yml');
        expect(names).toContain('校验 profile 树');
        expect(res.steps.every(s => s.ok)).toBe(true);
        expect(h.state.stepLog.some(s => s.status === 'ok')).toBe(true);
    });

    it('runs dump-config against the profile as the verification step', async () => {
        const h = harness();
        await runBackendSetup(h.ctx, h.withOpts({}));
        const dump = h.state.execCalls.find(c => c.args.includes('--dump-config'));
        expect(dump).toBeDefined();
        // Windows 上 dsh.cmd 会先解析成 node <bin.js>，入口参数在前；
        // 真正传给 dsh 的参数是末尾三个。
        expect(dump!.args.slice(-3)).toEqual(['--profile', PROFILE_NAME, '--dump-config']);
    });

    it('honors model/provider options in the patch', async () => {
        const h = harness();
        const res = await runBackendSetup(h.ctx, h.withOpts({ model: 'deepseek-v4-pro', provider: 'volcengine-ark' }));
        expect(res.ok).toBe(true);
        const paths = computeProfilePaths(h.ctx.homeDir(), h.ctx.env('DSH_HOME'));
        const patch = h.state.files.get(norm(paths.patchPath))!;
        expect(patch).toContain('provider: volcengine-ark');
        expect(patch).toContain('model: deepseek-v4-pro');
    });

    it('fails fast when dsh missing and no install authorized', async () => {
        const h = harness({ dshPath: null });
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.error).toContain('未找到 dsh');
        expect(res.errorCode).toBe('NO_DSH');
        expect(res.steps[0].ok).toBe(false);
    });

    it('installs dsh when authorized (npm via node <npm-cli.js> shim, not bare cmd)', async () => {
        if (process.platform !== 'win32') return; // Windows 专属：npm 是 .cmd shim 须经 node 直启
        const h = harness({ dshPath: null });
        const res = await runBackendSetup(h.ctx, h.withOpts({ allowInstallDsh: true }));
        expect(res.ok).toBe(true);
        const npmInstall = h.state.execCalls.find(c => c.args.includes('install') && c.args.some(a => a.includes('npm-cli.js')));
        expect(npmInstall).toBeDefined();
        expect(npmInstall?.program).toBe('node');
        expect(npmInstall?.args[0]).toBe(NPM_CLI_ENTRY);
        expect(npmInstall?.args).toContain('@deepseek-ai/dsh');
    });

    it('rejects dsh older than the bundle era with DSH_TOO_OLD', async () => {
        const h = harness({ dshVersionOutput: 'dsh 0.1.1-rc.2\n' });
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('DSH_TOO_OLD');
        expect(res.error).toContain('0.1.1-rc.2');
        expect(res.error).toContain(MIN_BUNDLE_DSH_VERSION);
        // 版本闸门在写盘之前：不应留下任何 profile 文件
        expect(h.state.files.size).toBe(0);
    });

    it('rejects an unparseable dsh version', async () => {
        const h = harness({ dshVersionOutput: '', versionExit: 1 });
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('DSH_TOO_OLD');
    });

    it('rejects model/provider with illegal chars (YAML injection guard)', async () => {
        const h = harness();
        const res = await runBackendSetup(h.ctx, h.withOpts({ model: 'bad\n- id: injected' }));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('INSTALL_FAILED');
    });

    it('fails with WRITE_FAILED when the profile directory cannot be created', async () => {
        const h = harness({ failMkdir: true });
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('WRITE_FAILED');
        expect(res.steps.some(s => s.name === '准备 profile 目录' && !s.ok)).toBe(true);
    });

    it('fails with WRITE_FAILED when package.json cannot be written (no false success)', async () => {
        const h = harness();
        const paths = computeProfilePaths(h.ctx.homeDir(), h.ctx.env('DSH_HOME'));
        h.state.failWritePaths = [paths.packageJsonPath];
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('WRITE_FAILED');
        expect(res.steps.some(s => s.name === '写入 profile package.json' && !s.ok)).toBe(true);
        // 写失败后不应继续跑验证
        expect(h.state.execCalls.some(c => c.args.includes('--dump-config'))).toBe(false);
    });

    it('fails with WRITE_FAILED when cordis.patch.yml cannot be written', async () => {
        const h = harness();
        const paths = computeProfilePaths(h.ctx.homeDir(), h.ctx.env('DSH_HOME'));
        h.state.failWritePaths = [paths.patchPath];
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('WRITE_FAILED');
        expect(res.steps.some(s => s.name === '写入 cordis.patch.yml' && !s.ok)).toBe(true);
    });

    it('fails with PROFILE_INVALID when dump-config exits non-zero', async () => {
        const h = harness({ dumpExit: 1, dumpStderr: 'Cannot find package "@deepseek-ai/dsh-acp-app"' });
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('PROFILE_INVALID');
        expect(res.error).toContain('Cannot find package');
    });

    it('fails with PROFILE_INVALID when file tools are missing from the composed tree', async () => {
        // 典型症状：只有 ACP bundle 生效、没有 tool-fs → agent 读不了 Vault
        const h = harness({ dumpStdout: `  name: '${ACP_APP_BUNDLE}'\n` });
        const res = await runBackendSetup(h.ctx, h.withOpts({}));
        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe('PROFILE_INVALID');
        expect(res.error).toContain('dsh-tool-fs');
    });
});

// ==================== resolveExecTarget ====================

describe('resolveExecTarget', () => {
    it('passes through plain executables', () => {
        const h = harness();
        const t = resolveExecTarget(h.ctx, 'C:/tools/dsh.exe');
        expect(t.program).toBe('C:/tools/dsh.exe');
        expect(t.args).toEqual([]);
    });
    it('resolves .ps1 through powershell.exe', () => {
        if (process.platform !== 'win32') return; // Windows 专属：.ps1 经 powershell.exe 启动
        const h = harness();
        const t = resolveExecTarget(h.ctx, 'C:/tools/setup.ps1');
        expect(t.program).toBe('powershell.exe');
        expect(t.args).toContain('-File');
    });
    it('resolves npm .cmd shim to node <npm-cli.js> (no cmd.exe / GBK)', () => {
        if (process.platform !== 'win32') return; // Windows 专属：.cmd shim 转 node 直启
        const h = harness();
        const t = resolveExecTarget(h.ctx, 'npm');
        expect(t.program).toBe('node');
        expect(t.args[0]).toBe(NPM_CLI_ENTRY);
    });
    it('falls back to shell for a .cmd shim with no resolvable JS entry', () => {
        if (process.platform !== 'win32') return;
        const h = harness();
        const t = resolveExecTarget(h.ctx, 'C:/tools/unknown.cmd');
        expect(t.program).toBe('C:/tools/unknown.cmd');
        expect(t.args).toEqual([]);
    });
});

// ==================== 默认值 ====================

describe('defaults', () => {
    it('keeps the documented provider/model defaults', () => {
        expect(DEFAULT_PROVIDER).toBe('deepseek-official');
        expect(DEFAULT_MODEL).toBe('deepseek-v4-flash');
    });
});