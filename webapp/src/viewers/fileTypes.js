// Files that viewers open by their name, without a `type` in qaboard.yaml. Apart from the viewers (OutputViewer.jsx)
// so that code that only needs the names doesn't load them: run cards show these files for runs created from code
// (runView.js). `qa upload` reads metrics from the same names: is_test_report in qaboard/test_reports.py, is_benchmarks
// in qaboard/benchmarks.py. Change one, change the other.

// Profiles the flame graph viewer reads (flamegraph/formats.js): QA-Board's *flame.json, folded stacks, speedscope,
// Chrome's .cpuprofile, gzipped or not. Other names need `type: flame`
export const is_flame_graph = path => /(flame\.json|\.folded|\.collapsed|\.stacks\.txt|\.speedscope\.json|\.cpuprofile)(\.gz)?$/i.test(path || '');

// JUnit XML test reports: junit.xml, report.junit.xml, Maven's and Gradle's TEST-*.xml
export const is_junit = path => /(^|\/)(junit|[^/]*[._-]junit|TEST-[^/]*)\.xml$/i.test(path || '');

// Test reports, shown by the test viewer (junit/): JUnit XML, go test -json (go-test.json, *.gotest.json), TRX (*.trx),
// CTRF (ctrf-report.json, *.ctrf.json), TAP (*.tap), Allure results in one file (allure-results.json, that `qa upload
// allure-results/` makes). The viewer reads their format from their content (junit/formats.js)
export const is_test_report = path => is_junit(path)
  || /(^|\/)([^/]*[._-])?go-?test\.(json|jsonl|ndjson)$/i.test(path || '')
  || /(^|\/)([^/]*[._-])?ctrf([._-]report)?\.json$/i.test(path || '')
  || /(^|\/)([^/]*[._-])?allure-results\.json$/i.test(path || '')
  || /\.(trx|tap)$/i.test(path || '');

// One of the results Allure's adapters write in allure-results/, <uuid>-result.json: the test viewer opens it, but it
// isn't a test report of the run's (its tiles, Trends): a run has one per test
export const is_allure_result = path => /(^|\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-result\.json$/i.test(path || '');

// Benchmark files: benchmarks.json, pytest.benchmarks.json, codec-bench.jsonl... Not a bare bench.json: projects had
// files with that name before the viewer. Other names need `type: benchmarks`. Files picked by their name that aren't
// benchmark files are shown as text, as before. Catch2 writes XML. BenchmarkDotNet and `locust --csv locust`
// name their files: Codec.EncodeBenchmarks-report-full-compressed.json, locust_stats.csv
export const is_benchmarks = path => /(^|\/)(([^/]*[._-])?benchmarks?|[^/]*[._-]bench)\.(json|jsonl|ndjson|xml)$/i.test(path || '')
  || /-report-(full|brief)(-compressed)?\.json$|(^|\/)([^/]*[._-])?locust_stats\.csv$/i.test(path || '');

// Conversations with LLMs, shown by the transcript viewer (transcript/): transcript.json, agent.transcript.jsonl...
// Inspect's logs have names of their own (<date>_<task>_<id>.json): they need `type: transcript`. Files picked by their
// name that aren't conversations are shown as text.
export const is_transcript = path => /(^|\/)([^/]*[._-])?transcripts?\.(json|jsonl|ndjson)$/i.test(path || '');

// Text people read as sentences (notes, transcripts, logs): the text viewer wraps their long lines. In code and tables, a line is a
// line. Files without an extension are often notes or logs.
export const is_prose = path => /(\.(txt|md|markdown|rst|log|out|err)|(^|\/)[^./]+)$/i.test(path || '');

// Patches: shown as text, highlighted as diffs (text.jsx). Runs save their local changes as .qaboard/local-changes.patch
export const is_patch = path => /\.(patch|diff)$/i.test(path || '');

// Audio files, shown by the audio viewer (audio/AudioViewer.jsx). Ogg and WebM videos (.ogv, .webm) are videos.
export const is_audio = path => /\.(wav|mp3|flac|ogg|oga|opus|m4a|aac)$/i.test(path || '');

// 3D volumes, shown by the volume viewer (volume/VolumeViewer.jsx): NIfTI files, gzipped or not. Other names need
// `type: volume/nifti`
export const is_volume = path => /\.nii(\.gz)?$/i.test(path || '');

// Robotics recordings, shown by the recording viewer (rerun/RecordingViewer.jsx, the Rerun viewer): MCAP (ROS 2,
// Foxglove's schemas) and Rerun's .rrd. ROS 1 bags and ROS 2's .db3 aren't read: convert them with `mcap convert`.
export const is_recording = path => /\.(mcap|rrd)$/i.test(path || '');

// Tables saved as text, shown by the CSV viewer (csv-viewer.jsx), as curves or as a table: CSV, TSV, and GROMACS's .xvg.
// Other names need `type: csv`. Files that aren't tables are shown as text.
export const is_csv = path => /\.(csv|tsv|xvg)$/i.test(path || '');

// S-parameters over frequency (.s1p, .s2p...), shown by the signals' viewer (signals-viewer.jsx). Other names need
// `type: touchstone`, with the number of ports in the file (version 2)
export const is_touchstone = path => /\.s\d+p$/i.test(path || '');

// SPICE simulators' raw files, or cameras' images: the header says which (raw-viewer.jsx)
export const is_maybe_spice = path => /\.raw$/i.test(path || '');
