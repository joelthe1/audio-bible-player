/** Embedded in each chapter page as <script type="application/json" class="chapter-data">. */
export interface ChapterData {
  id: string;            // "osti/mat/1"
  url: string;           // "/osti/mat/1/"
  title: string;         // "మత్తయి 1"
  bible: string;         // "Osti"
  audio: { webm: string; m4a: string };
  duration: number;
  verses: [number, number][] | null; // [verse, startSeconds]
  prev: string | null;   // page URLs
  next: string | null;
}
