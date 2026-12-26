import { routeEdges, type RouteRequest } from './edgeRouter'

self.onmessage = ({ data }: MessageEvent<RouteRequest>) => self.postMessage(routeEdges(data))
