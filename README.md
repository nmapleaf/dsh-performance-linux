# dsh-performance-linux

DSH 性能监控的 Linux 版：在侧栏底部实时显示 DSH 占用的 CPU 与内存，点开是一个面板页，
用 `/proc` 直读回答三个问题——DSH 现在吃掉多少、谁在吃、这些数字怎么来的。

参考 [dsh-performance](https://github.com/wanyi424/dsh-performance) 的信息架构重写：原版的采集器是
C# 编出的 `.exe`，只认 Windows；这里换成纯 Node 读 `/proc`，没有子进程、没有原生 addon、不需要提权。

## 安装

在 DSH 的插件管理里安装本目录（`plugin_manager` 的 `install_bundle`，target 指向本仓库根），
或在 profile 的 `package.json` 里把它列为依赖。装好后重启一次 DSH：Host 侧的采样与路由在那个进程里，
重启才会生效；Client 侧刷新页面即可。

```bash
pnpm install
pnpm build     # lib/host.js + lib/client.js
pnpm test
```

## 面板里有什么

- **结论与数字**：DSH 的 CPU 占比（换算成几核）、常驻内存、整机负载、进程与采集耗时、宿主 JS 堆、界面卡顿。
- **谁在占用**：分两层。上面是「DSH 各部分」——界面、GPU、后台；界面只给这个标签页的长帧统计，GPU 标为不可测，后台可展开成宿主进程里每个插件一行（含没有占用的插件）、DSH 内核与运行时，并补上 DSH 启动的程序与已退出程序。每行有 15 分钟 CPU 平均、当前内存、趋势 spark 与说明；点程序行开详情抽屉，可看 PID、启动时间、脱敏后的命令行。
- **CPU 归因**：宿主进程内 V8 CPU profiler 采样，把 JS 时间拆到「DSH 内核」与各插件，可暂停。
- **复制报告**：一段 Markdown，含结论、分层占用、程序表、归因与界面数据。Web 版没有 DSH 自己的渲染进程或 GPU 进程，所以那两行不编 CPU%/内存，只写能测到什么。

## 口径

| 指标 | 来源 |
| --- | --- |
| DSH CPU | 两次 `/proc/<pid>/stat` 的 utime+stime 之差 ÷ 采样间隔 ÷ 逻辑核数 |
| DSH 内存 | `/proc/<pid>/status` 的 VmRSS，树内求和（共享库重复计入，是上限） |
| 详情 PSS | `/proc/<pid>/smaps_rollup` 的 Pss，共享页按比例分摊 |
| 整机 CPU / 内存 | `/proc/stat`、`/proc/meminfo` |
| 启动时间 | `/proc/<pid>/stat` 的 starttime + `/proc/stat` 的 btime |
| 插件归因 | `node:inspector` 的 CPU profiler，采样到插件安装目录的调用栈；DSH 安装目录算内核 |
| 界面卡顿 | 浏览器内的 LoAF（>50 ms 帧）与慢交互（>200 ms 事件），1 小时窗口 |

进程树以运行插件的宿主进程为根：插件代码跑在 DSH 进程里，所以树下就是它启动的 MCP、Agent 与 shell；
浏览器标签页不在树里，DSH 的整机占比因此不含渲染进程。脱离进程树的 daemon 进程不会出现在「谁在占用」里。

## 隐私

命令行在采集阶段就脱敏：`-s` / `--token` / `--api-key` 一类的旗标值、`--flag=value`、URL 里的凭据参数、
`sk-…` / `ghp_…` / `AKIA…` 等已知 token 形状都替换成 `***`。原始 argv 不落盘、不进报告，界面与复制出的文本里只有脱敏结果。

## 已知边界

- 仅 Linux（依赖 `/proc`）。
- 归因是采样，不是记账：极短的一次执行可能落在两次采样之间。
- 共享库让 VmRSS 偏大，跨进程比较看 PSS 更准。
