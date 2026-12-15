export interface ZipEntry {
  name: string | number[];
  data?: string | Buffer;
  method?: number;
  mode?: number;
  host?: number;
  dos?: number;
  utf8?: boolean;
  size?: number;
  localName?: string;
  flags?: number;
  extra?: number[];
}

export declare function zip(entries: readonly ZipEntry[]): Buffer;
