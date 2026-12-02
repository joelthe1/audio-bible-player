export interface AudioUrls { webm: string; m4a: string }
export interface AudioSizes { webm: number; m4a: number }

/** Embedded in each chapter page as <script type="application/json" class="chapter-data">. */
export interface ChapterData {
  id: string;            // "osti/mat/1"
  url: string;           // "/osti/mat/1/"
  title: string;         // "మత్తయి 1"
  bible: string;         // "Osti"
  audio: AudioUrls;      // versioned URLs (?v=<encode key>)
  size: AudioSizes;
  duration: number;
  verses: [number, number][] | null; // [verse, startSeconds]
  prev: string | null;   // page URLs
  next: string | null;
}

/** /<bible>/manifest.json */
export interface BibleManifest {
  id: string;
  name: string;
  books: {
    code: string;
    slug: string;
    name: string;
    lang: string;
    chapters: { n: number; url: string; audio: AudioUrls; size: AudioSizes; duration: number; verses: number | null }[];
  }[];
}

/** What the download manager needs to save a chapter. */
export interface Downloadable {
  url: string;
  audio: AudioUrls;
  size: AudioSizes;
}
