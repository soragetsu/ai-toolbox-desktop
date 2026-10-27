const ROUTE_QUERY_EVENT = 'hela:route-query'

type RouteLocation = Pick<Location, 'search' | 'hash'>

export function routeQuery(location: RouteLocation): URLSearchParams {
  const query = new URLSearchParams(location.search)
  const index = location.hash.indexOf('?')
  if (index >= 0) new URLSearchParams(location.hash.slice(index + 1)).forEach((value, key) => query.set(key, value))
  return query
}

export function notifyRouteQueryChanged(target: EventTarget = window) {
  target.dispatchEvent(new Event(ROUTE_QUERY_EVENT))
}

export function subscribeRouteQuery(target: EventTarget, onChange: () => void) {
  target.addEventListener(ROUTE_QUERY_EVENT, onChange)
  target.addEventListener('hashchange', onChange)
  target.addEventListener('popstate', onChange)
  return () => {
    target.removeEventListener(ROUTE_QUERY_EVENT, onChange)
    target.removeEventListener('hashchange', onChange)
    target.removeEventListener('popstate', onChange)
  }
}
