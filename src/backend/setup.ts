// ==================== 一键配置 DSH ACP 后端（Phase 1.2 · bundle 式 profile） ====================
// dsh >= 0.2 起，ACP 服务器不再是独立的 dsh-acp-demo bin，而是官方 profile bundle
// @deepseek-ai/dsh-acp-app（配合基座 @deepseek-ai/dsh-base）。
// 正确装配 = profile 目录里只有两样东西：
//   package.json        dsh.profile.bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app']
//   cordis.patch.yml    用户层补丁（只覆盖 ACP 的 provider / model）
// 启动 = `dsh --profile acp`；cwd 即 Vault 根目录，工具（read/write/edit/glob/grep/pwsh）
// 与 ACP stdio 传输全部由 bundle 带进来。
//
// 旧的「装 dsh-acp-demo + 手写 cordis.yml + node bin.js -c」在 0.2+ 上必然失败：
// demo 包停更在 0.1.x，其 node_modules 里没有 dsh-llm-deepseek / dsh-fs-sandbox，
// loader 整棵树加载失败 → 进程退出码 1；而且它的依赖里根本没有 dsh-tool-fs，
// 即使侥幸跑起来，agent 也没有任何文件工具、读不了 Vault。
// 另外 dsh 启动时会用空壳重写 profile 的 cordis.yml，往那里手写插件树本来就是错的文件。
//
// 纯函数直接可测；执行侧通过注入的 SetupContext 提供 fs / 进程能力，
// 单测用内存 mock，不触发真实网络与安装。

import * as path from 'path';

// ==================== 常量 ====================

export const DSH_NPM_PACKAGE = '@deepseek-ai/dsh';
/** 官方 ACP app bundle：ACP stdio 传输 + 进程/会话生命周期。 */
export const ACP_APP_BUNDLE = '@deepseek-ai/dsh-acp-app';
/** 基座 bundle：llm / fs / tool-fs / tool-fs-search / tool-pwsh / sandbox 等内核与工具。 */
export const BASE_BUNDLE = '@deepseek-ai/dsh-base';
/** bundle 式 ACP 自此版本起提供；更早的 dsh 只有 dsh-acp-demo 独立 bin。 */
export const MIN_BUNDLE_DSH_VERSION = '0.2.0';
/** profile 名：`dsh --profile acp` 即加载 $DSH_HOME/profiles/acp。 */
export const PROFILE_NAME = 'acp';
export const DEFAULT_MODEL = 'deepseek-v4-flash';
export const DEFAULT_PROVIDER = 'deepseek-official';

/** model/provider 写入 cordis.patch.yml 前须通过白名单校验（防 YAML 注入到用户自己的 profile）。 */
const MODEL_PROVIDER_RE = /^[A-Za-z0-9._-]+$/;

// ==================== 纯函数 ====================

/** 解析 `dsh --version` 输出中的版本号；无法解析返回 'unknown'。 */
export function parseDshVersion(output: string): string {
    const m = String(output).trim().match(/(\d+\.\d+\.\d+(?:[-.][\w.]+)*)/);
    return m ? m[1] : 'unknown';
}

/** 取 major.minor.patch 数字三元组；预发布后缀（-rc.2 等）不参与比较。 */
export function parseVersionTriple(version: string | null | undefined): [number, number, number] | null {
    const m = String(version || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * 该 dsh 版本是否支持 bundle 式 ACP（>= 0.2.0）。
 * 预发布版本按同一 major.minor.patch 处理：0.2.0-rc.2 已带 dsh-acp-app，视为可用。
 */
export function isBundleAcpVersion(version: string | null | undefined): boolean {
    const got = parseVersionTriple(version);
    const min = parseVersionTriple(MIN_BUNDLE_DSH_VERSION);
    if (!got || !min) return false;
    for (let i = 0; i < 3; i += 1) {
        if (got[i] !== min[i]) return got[i] > min[i];
    }
    return true;
}

/**
 * 生成 profile package.json：两个 bundle 决定整棵树。
 * 这里刻意不写 dependencies —— bundle 由 dsh 的安装锚点解析，不需要 pnpm install。
 */
export function buildProfilePackageJson(): string {
    const manifest = {
        name: `dsh-profile-${PROFILE_NAME}`,
        private: true,
        dsh: {
            profile: {
                bundles: [BASE_BUNDLE, ACP_APP_BUNDLE],
            },
        },
    };
    return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** cordis.patch.yml 参数。 */
export interface PatchOptions {
    model: string;
    provider: string;
}

/**
 * 生成 profile 的用户层补丁：只覆盖 ACP 的模型通道。
 * 不改动 bundle 带来的任何一行（fs / tools / sandbox 全部保留默认）。
 */
export function buildPatchYml(opts: PatchOptions): string {
    const { model, provider } = opts;
    return [
        '# BuddyBridge Deep 生成的用户层补丁（每次「一键配置后端」都会重写本文件）。',
        '# 基座与工具来自 package.json 里的 dsh-base + dsh-acp-app 两个 bundle，',
        '# 这里只覆盖 ACP 的模型通道；换模型只改下面两行即可。',
        '',
        '- id: acp',
        '  config:',
        `    provider: ${provider}`,
        `    model: ${model}`,
        '',
    ].join('\n');
}

/** profile 相关路径集合。 */
export interface ProfilePaths {
    dshHome: string;
    profileDir: string;
    cordisPath: string;
    packageJsonPath: string;
    patchPath: string;
}

/** 计算 profile 路径（DSH_HOME 环境变量优先，缺省 ~/.dsh）。 */
export function computeProfilePaths(homeDir: string, envDshHome?: string): ProfilePaths {
    const dshHome = envDshHome && envDshHome.trim()
        ? envDshHome.trim()
        : path.join(homeDir, '.dsh');
    const profileDir = path.join(dshHome, 'profiles', PROFILE_NAME);
    return {
        dshHome,
        profileDir,
        cordisPath: path.join(profileDir, 'cordis.yml'),
        packageJsonPath: path.join(profileDir, 'package.json'),
        patchPath: path.join(profileDir, 'cordis.patch.yml'),
    };
}

/** ACP 启动命令：正式入口，插件按空格切分后直接 spawn。 */
export function computeAcpCommand(): string {
    return `dsh --profile ${PROFILE_NAME}`;
}

// ==================== 执行上下文（可注入，便于测试） ====================

export interface SpawnResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

export interface SetupContext {
    homeDir(): string;
    env(name: string): string | undefined;
    exists(p: string): boolean;
    readFile(p: string): string | null;
    writeFile(p: string, content: string): boolean;
    mkdir(p: string): boolean;
    /** 执行命令（非 shell），等待结束并捕获输出。 */
    exec(program: string, args: string[], opts?: { cwd?: string }): Promise<SpawnResult>;
    /** 解析可执行文件（复用 cli.resolveExecutable 语义）。 */
    resolveExecutable(program: string): string | null;
    /** 解析 .cmd/.bat shim 的真实 JS 入口（复用 cli.resolveShimTarget 语义）。 */
    resolveShimTarget(shimPath: string): string | null;
}

/** 把可执行路径解析为可直接 spawn 的 {program, args}（.cmd/.bat → node <entry> 绕开 cmd.exe）。 */
export function resolveExecTarget(ctx: SetupContext, program: string): { program: string; args: string[] } {
    const resolved = ctx.resolveExecutable(program) || program;
    const ext = path.extname(resolved).toLowerCase();
    if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
        const entry = ctx.resolveShimTarget(resolved);
        if (entry) {
            const node = ctx.resolveExecutable('node') || 'node';
            return { program: node, args: [entry] };
        }
    }
    if (process.platform === 'win32' && ext === '.ps1') {
        return {
            program: 'powershell.exe',
            args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved],
        };
    }
    return { program: resolved, args: [] };
}

// ==================== 编排 ====================

export type SetupStepStatus = 'running' | 'ok' | 'fail';

export interface SetupStep {
    name: string;
    ok: boolean;
    detail?: string;
}

export interface SetupOptions {
    model?: string;
    provider?: string;
    /** 允许 `npm install -g @deepseek-ai/dsh`（UI 由确认框授权后置 true；默认 false）。 */
    allowInstallDsh?: boolean;
    onStep?: (name: string, status: SetupStepStatus, detail?: string) => void;
}

export interface SetupResult {
    ok: boolean;
    steps: SetupStep[];
    /** 成功后可直接写入设置项 acpCommand 的启动命令。 */
    acpCommand?: string;
    error?: string;
    /** 稳定错误码，供 UI 做结构化分支（避免匹配文案）。 */
    errorCode?: 'NO_DSH' | 'INSTALL_FAILED' | 'DSH_TOO_OLD' | 'WRITE_FAILED' | 'PROFILE_INVALID';
}

/** 执行 dsh 命令（返回实际 exit code；null 表示无法解析时按 1 处理）。 */
async function execDsh(ctx: SetupContext, dshPath: string, args: string[], cwd?: string): Promise<SpawnResult> {
    const target = resolveExecTarget(ctx, dshPath);
    return ctx.exec(target.program, [...target.args, ...args], cwd ? { cwd } : undefined);
}

/** dump-config 输出里必须出现的行：ACP bundle 已插入 + 文件工具已挂载。 */
const VERIFY_MARKERS = [ACP_APP_BUNDLE, 'dsh-tool-fs'];

/**
 * 一键配置后端主流程。
 * 所有写盘/全局安装均发生在调用方（UI）已确认的前提下。
 */
export async function runBackendSetup(ctx: SetupContext, opts: SetupOptions = {}): Promise<SetupResult> {
    const model = opts.model || DEFAULT_MODEL;
    const provider = opts.provider || DEFAULT_PROVIDER;
    const steps: SetupStep[] = [];
    const report = (name: string, ok: boolean, detail?: string) => {
        steps.push({ name, ok, detail });
        opts.onStep?.(name, ok ? 'ok' : 'fail', detail);
    };

    // 写入 cordis.patch.yml 前校验 model/provider（防 YAML 注入）
    if (!MODEL_PROVIDER_RE.test(model) || !MODEL_PROVIDER_RE.test(provider)) {
        report('校验配置', false, 'model/provider 包含非法字符');
        return { ok: false, steps, error: 'model/provider 参数非法', errorCode: 'INSTALL_FAILED' };
    }

    // ---- 0. 探测 / 安装 dsh ----
    let dshPath = ctx.resolveExecutable('dsh');
    if (!dshPath) {
        if (opts.allowInstallDsh) {
            opts.onStep?.('安装 dsh', 'running');
            // npm 在 Windows 是 .cmd shim，须经 resolveExecTarget 转 node <npm-cli.js> 直启
            const npmTarget = resolveExecTarget(ctx, 'npm');
            const inst = await ctx.exec(npmTarget.program, [...npmTarget.args, 'install', '-g', DSH_NPM_PACKAGE]);
            if (inst.code !== 0) {
                report('安装 dsh', false, (inst.stderr || inst.stdout || 'npm install 失败').substring(0, 300));
                return { ok: false, steps, error: '无法安装 dsh', errorCode: 'INSTALL_FAILED' };
            }
            dshPath = ctx.resolveExecutable('dsh');
            if (!dshPath) {
                report('安装 dsh', false, '安装后仍找不到 dsh');
                return { ok: false, steps, error: 'dsh 安装后不可用', errorCode: 'INSTALL_FAILED' };
            }
        } else {
            report('检测 dsh', false, `未找到 dsh。请先安装：npm install -g ${DSH_NPM_PACKAGE}，或允许插件自动安装。`);
            return { ok: false, steps, error: '未找到 dsh', errorCode: 'NO_DSH' };
        }
    }
    report('检测 dsh', true, dshPath);

    // ---- 1. 版本闸门：bundle 式 ACP 需要 dsh >= 0.2 ----
    const verRes = await execDsh(ctx, dshPath, ['--version']);
    const dshVersion = verRes.code === 0 ? parseDshVersion(verRes.stdout) : 'unknown';
    if (!isBundleAcpVersion(dshVersion)) {
        const detail = dshVersion === 'unknown'
            ? `无法识别 dsh 版本（输出：${(verRes.stdout || verRes.stderr || '').trim().slice(0, 120) || '空'}）；bundle 式 ACP 需要 dsh >= ${MIN_BUNDLE_DSH_VERSION}`
            : `dsh ${dshVersion} 过旧；bundle 式 ACP 需要 >= ${MIN_BUNDLE_DSH_VERSION}。请先升级：npm install -g ${DSH_NPM_PACKAGE}@latest`;
        report('校验 dsh 版本', false, detail);
        return { ok: false, steps, error: detail, errorCode: 'DSH_TOO_OLD' };
    }
    report('校验 dsh 版本', true, `dsh ${dshVersion}（>= ${MIN_BUNDLE_DSH_VERSION}，支持 ${ACP_APP_BUNDLE}）`);

    // ---- 2. profile 目录 ----
    const paths = computeProfilePaths(ctx.homeDir(), ctx.env('DSH_HOME'));
    if (!ctx.exists(paths.profileDir) && !ctx.mkdir(paths.profileDir)) {
        report('准备 profile 目录', false, `无法创建目录：${paths.profileDir}`);
        return { ok: false, steps, error: '无法创建 profile 目录', errorCode: 'WRITE_FAILED' };
    }
    report('准备 profile 目录', true, paths.profileDir);

    // ---- 3. package.json（两个 bundle 决定整棵树） ----
    if (!ctx.writeFile(paths.packageJsonPath, buildProfilePackageJson())) {
        report('写入 profile package.json', false, `写入失败：${paths.packageJsonPath}`);
        return { ok: false, steps, error: '无法写入 profile package.json', errorCode: 'WRITE_FAILED' };
    }
    report('写入 profile package.json', true, `bundles: ${BASE_BUNDLE} + ${ACP_APP_BUNDLE}`);

    // ---- 4. cordis.patch.yml（只覆盖模型通道） ----
    if (!ctx.writeFile(paths.patchPath, buildPatchYml({ model, provider }))) {
        report('写入 cordis.patch.yml', false, `写入失败：${paths.patchPath}`);
        return { ok: false, steps, error: '无法写入 cordis.patch.yml', errorCode: 'WRITE_FAILED' };
    }
    report('写入 cordis.patch.yml', true, `provider=${provider} model=${model}`);

    // ---- 5. 装配验证：树能组装出来、且带文件工具，才算真的可用 ----
    opts.onStep?.('校验 profile 树', 'running');
    const dump = await execDsh(ctx, dshPath, ['--profile', PROFILE_NAME, '--dump-config']);
    if (dump.code !== 0) {
        const detail = (dump.stderr || dump.stdout || 'dump-config 失败').trim().substring(0, 400);
        report('校验 profile 树', false, detail);
        return { ok: false, steps, error: `profile 树加载失败：${detail}`, errorCode: 'PROFILE_INVALID' };
    }
    const composed = dump.stdout || '';
    const missing = VERIFY_MARKERS.filter(marker => !composed.includes(marker));
    if (missing.length > 0) {
        const detail = `组装结果缺少：${missing.join('、')}`;
        report('校验 profile 树', false, detail);
        return { ok: false, steps, error: detail, errorCode: 'PROFILE_INVALID' };
    }
    report('校验 profile 树', true, 'ACP 传输与文件工具均已挂载');

    // ---- 6. 组装 ACP 命令 ----
    const acpCommand = computeAcpCommand();
    report('组装 ACP 命令', true, acpCommand);

    return { ok: true, steps, acpCommand };
}