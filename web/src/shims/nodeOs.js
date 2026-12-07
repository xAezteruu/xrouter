// Client-side node:os stand-in — same shape Next's browser polyfill provided:
// every function exists so module init never throws, values are inert.
export const EOL = "\n";
export const arch = () => "browser";
export const platform = () => "browser";
export const type = () => "Browser";
export const release = () => "";
export const hostname = () => "";
export const tmpdir = () => "/tmp";
export const homedir = () => "/";
export const cpus = () => [];
export const freemem = () => 0;
export const totalmem = () => 0;
export const uptime = () => 0;
export const loadavg = () => [0, 0, 0];
export const networkInterfaces = () => ({});
export const userInfo = () => ({ username: "browser", homedir: "/", shell: null });
export const availableParallelism = () => 1;
export const endianness = () => "LE";

export default {
  EOL,
  arch,
  platform,
  type,
  release,
  hostname,
  tmpdir,
  homedir,
  cpus,
  freemem,
  totalmem,
  uptime,
  loadavg,
  networkInterfaces,
  userInfo,
  availableParallelism,
  endianness,
};
