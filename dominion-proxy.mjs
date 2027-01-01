const ORIGIN_HOST = 'dominion-city-sewv.netlify.app';

export default {
  fetch(request) {
    const url = new URL(request.url);
    url.protocol = 'https:';
    url.hostname = ORIGIN_HOST;
    url.port = '';
    return fetch(new Request(url, request));
  },
};
