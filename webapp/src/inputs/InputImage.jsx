// An input in the image viewer (src/image-viewer): zoom, pixel values, histograms... Loaded on demand: OpenSeadragon is big.
// The input's file itself, never a preview: through the site's image server (raw formats need one that reads them),
// else as browsers decode it. With its `file` (/s/...), the server reads its own values (raw, 16-bit...) and its sensor,
// as for runs' images. When nothing opens it, `fallback(error)` shows instead.
import { useQuery } from '@tanstack/react-query';
import { Spinner } from '@blueprintjs/core';

import { ImageViewer, openImage } from '../image-viewer';
import { useUser } from '../hooks';
import { usePrefsStore } from '../stores/prefs';
import { getPixels, getLevelsTile, getImageAnalysis, getImageHighlight } from '../viewers/images/serverValues';
import '../viewers/images/image-viewer-theme.css';


const SIGN_IN_VALUES = "Sign in (in the sidebar) to read the image's own values: raw, 16-bit…";

const InputImage = ({ project, image, notice, syncKey, fallback }) => {
  const pixel_values = usePrefsStore(state => state.imagePixelValues);
  const setPixelValues = usePrefsStore(state => state.setImagePixelValues);
  // what users said of the sensor of the project's raw images, shared with its runs' images
  const sensor = usePrefsStore(state => state.imageSensor[project]);
  const setSensor = usePrefsStore(state => state.setImageSensor);
  const signed_in = useUser().is_logged;
  const values = !!image.file && signed_in;
  // whether anything opens it: else the fallback says why, rather than an empty viewer
  const opens = useQuery({
    queryKey: ['input-image-opens', image.iiif ?? null, image.url ?? null],
    queryFn: ({ signal }) => openImage(image, { signal }).then(() => true),
    enabled: !!fallback,
    retry: false,
    staleTime: Infinity,
  });
  if (fallback && opens.isPending) return <Spinner size={32} aria-label="Loading the image"/>;
  if (fallback && opens.isError) return fallback(opens.error);
  return <ImageViewer
    className="qaboard-image-viewer"
    style={{ width: '100%', maxWidth: '100%' }}
    image={image}
    pixelValues={values || pixel_values !== 'image' ? pixel_values : 'display'}
    onPixelValuesChange={setPixelValues}
    sensor={sensor}
    onSensorChange={value => setSensor(project, value)}
    sensorRemembered="for the project, in this browser"
    getPixels={values ? getPixels : undefined}
    getImageAnalysis={values ? getImageAnalysis : undefined}
    getImageHighlight={values ? getImageHighlight : undefined}
    getLevelsTile={values ? getLevelsTile : undefined}
    imageValuesUnavailable={values ? undefined : image.file ? SIGN_IN_VALUES : "QA-Board doesn't read this file: the values shown are the displayed ones."}
    syncKey={syncKey}
    theme="dark"
    maxHeight={height => height - 190}
    notice={notice}
  />;
};

export default InputImage;
