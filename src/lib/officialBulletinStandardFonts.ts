import { PDFDocument, StandardFonts } from 'pdf-lib';

export const OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER = Object.freeze({
  package: 'pdf-lib',
  version: '1.17.1',
  standardFontDataPackage: '@pdf-lib/standard-fonts',
  standardFontDataVersion: '1.0.0',
});

const DESCRIPTOR_PREFIX = 'ECOLETRACK_STANDARD_PDF_FONT_V1\n';

const STANDARD_FONT_SPECS = {
  regular: {
    style: 'regular',
    standardFont: StandardFonts.TimesRoman,
  },
  bold: {
    style: 'bold',
    standardFont: StandardFonts.TimesRomanBold,
  },
  boldItalic: {
    style: 'bold-italic',
    standardFont: StandardFonts.TimesRomanBoldItalic,
  },
} as const;

export type OfficialBulletinStandardFontFaces = {
  readonly [Style in keyof typeof STANDARD_FONT_SPECS]:
    typeof STANDARD_FONT_SPECS[Style]['standardFont'];
};

export interface OfficialBulletinFontResourceBytes {
  readonly regular: Uint8Array;
  readonly bold: Uint8Array;
  readonly boldItalic: Uint8Array;
}

export type OfficialBulletinFontResourceSelection =
  | {
    readonly kind: 'standard';
    readonly fonts: OfficialBulletinStandardFontFaces;
  }
  | {
    readonly kind: 'legacy_ttf';
    readonly bytes: OfficialBulletinFontResourceBytes;
  };

function createDescriptor(style: keyof typeof STANDARD_FONT_SPECS): Buffer {
  const specification = STANDARD_FONT_SPECS[style];
  return Buffer.from(`${DESCRIPTOR_PREFIX}${JSON.stringify({
    format: 'ecoletrack.standard-pdf-font',
    version: 1,
    renderer: {
      package: OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER.package,
      version: OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER.version,
    },
    standardFontData: {
      package: OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER.standardFontDataPackage,
      version: OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER.standardFontDataVersion,
    },
    encoding: 'WinAnsiEncoding',
    style: specification.style,
    standardFont: specification.standardFont,
  })}`, 'utf8');
}

export function createOfficialBulletinStandardFontResources(): OfficialBulletinFontResourceBytes {
  return {
    regular: createDescriptor('regular'),
    bold: createDescriptor('bold'),
    boldItalic: createDescriptor('boldItalic'),
  };
}

function hasDescriptorPrefix(bytes: Uint8Array): boolean {
  return Buffer.from(bytes).subarray(0, Buffer.byteLength(DESCRIPTOR_PREFIX, 'utf8'))
    .equals(Buffer.from(DESCRIPTOR_PREFIX, 'utf8'));
}

function invalidDescriptor(): never {
  const error = new Error('The archived standard PDF font descriptor is invalid or inconsistent.');
  Object.assign(error, { code: 'OFFICIAL_BULLETIN_RENDER_FONT_DESCRIPTOR_INVALID' });
  throw error;
}

export function resolveOfficialBulletinFontResources(
  bytes: OfficialBulletinFontResourceBytes,
): OfficialBulletinFontResourceSelection {
  const entries = [
    bytes.regular,
    bytes.bold,
    bytes.boldItalic,
  ];
  const marked = entries.map(hasDescriptorPrefix);

  if (marked.every((value) => !value)) {
    return { kind: 'legacy_ttf', bytes };
  }
  if (!marked.every(Boolean)) invalidDescriptor();

  const expected = createOfficialBulletinStandardFontResources();
  if (
    !Buffer.from(bytes.regular).equals(expected.regular)
    || !Buffer.from(bytes.bold).equals(expected.bold)
    || !Buffer.from(bytes.boldItalic).equals(expected.boldItalic)
  ) {
    invalidDescriptor();
  }

  return {
    kind: 'standard',
    fonts: {
      regular: StandardFonts.TimesRoman,
      bold: StandardFonts.TimesRomanBold,
      boldItalic: StandardFonts.TimesRomanBoldItalic,
    },
  };
}

let standardFontsPreflight: Promise<void> | undefined;

export function preflightOfficialBulletinStandardFonts(): Promise<void> {
  if (!standardFontsPreflight) {
    standardFontsPreflight = (async () => {
      try {
        const pdf = await PDFDocument.create();
        await Promise.all([
          pdf.embedFont(StandardFonts.TimesRoman),
          pdf.embedFont(StandardFonts.TimesRomanBold),
          pdf.embedFont(StandardFonts.TimesRomanBoldItalic),
        ]);
        resolveOfficialBulletinFontResources(createOfficialBulletinStandardFontResources());
      } catch (cause) {
        const error = new Error(
          'The historical standard PDF fonts required for official bulletin rendering are unavailable.',
        );
        Object.assign(error, {
          code: 'OFFICIAL_BULLETIN_RENDER_STANDARD_FONTS_UNAVAILABLE',
          cause,
        });
        throw error;
      }
    })();
  }
  return standardFontsPreflight;
}
