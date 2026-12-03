export interface StaticSegment {
  type: 'static';
  value: string;
}

export interface ParamSegment {
  type: 'param';
  name: string;
  suffix: string;
}

export interface RestSegment {
  type: 'rest';
  name: string;
}

export type Segment = StaticSegment | ParamSegment | RestSegment;

const paramRegex = /^\{(\w+)\}([^{}]*)$/;
const restRegex = /^\{(\w+)\*\}$/;

const compileSegment = (part: string, pattern: string): Segment => {
  const rest = restRegex.exec(part);
  if (rest !== null) {
    return { type: 'rest', name: rest[1] };
  }

  const param = paramRegex.exec(part);
  if (param !== null) {
    return { type: 'param', name: param[1], suffix: param[2] };
  }

  if (part === '' || part.includes('{') || part.includes('}')) {
    throw new Error(`Motif de route invalide : ${pattern}`);
  }

  return { type: 'static', value: part };
};

export const compilePattern = (pattern: string): Segment[] => {
  if (!pattern.startsWith('/')) {
    throw new Error(`Motif de route invalide : ${pattern}`);
  }
  if (pattern === '/') {
    return [];
  }

  const parts = pattern.split('/').slice(1);
  const segments: Segment[] = [];
  const names: string[] = [];

  for (let index = 0; index < parts.length; index++) {
    const segment = compileSegment(parts[index], pattern);

    if (segment.type === 'rest' && index !== parts.length - 1) {
      throw new Error(`Le paramètre « ${segment.name} » doit être à la fin du motif : ${pattern}`);
    }
    if (segment.type !== 'static') {
      if (names.includes(segment.name)) {
        throw new Error(`Paramètre « ${segment.name} » en double dans le motif : ${pattern}`);
      }
      names.push(segment.name);
    }

    segments.push(segment);
  }

  return segments;
};

export const splitPath = (path: string): string[] | null => {
  if (path === '/') {
    return [];
  }

  const parts: string[] = [];
  for (const part of path.split('/').slice(1)) {
    try {
      parts.push(decodeURIComponent(part));
    } catch {
      return null;
    }
  }

  return parts;
};

export const matchParam = (segment: ParamSegment, part: string): string | null => {
  if (part.length <= segment.suffix.length) {
    return null;
  }
  if (!part.endsWith(segment.suffix)) {
    return null;
  }

  return part.slice(0, part.length - segment.suffix.length);
};
