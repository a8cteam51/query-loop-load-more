import domReady from '@wordpress/dom-ready';

const qllmLoadStart = new Event( 'qllmLoadStart' );
const qllmLoadEnd = new Event( 'qllmLoadEnd' );

const getUrlWithParam = ( param = '', value = '' ) => {
	// new URL based on current URL
	const url = new URL( window.location.href );

	if ( param !== '' ) {
		url.searchParams.set( param, value );
	}

	return url;
};

/**
 * The only query parameter name the button is allowed to drive the fetch with:
 * the plugin's own pagination parameter, which is `paged` for inherited queries
 * or `query-<id>-page` for custom queries. Anything else (e.g. `rest_route`) is
 * rejected so the request can only ever be the site's own paginated page.
 *
 * @param {string} name Parameter name taken from the button's data attribute.
 * @return {boolean} True if the name is the plugin's pagination parameter.
 */
const isAllowedPageParam = ( name ) =>
	'paged' === name || /^query-\d+-page$/.test( name );

/**
 * A page number must be a plain positive integer. This keeps the fetched URL a
 * normal pagination request and keeps the value out of any other role.
 *
 * @param {string} value Page number taken from the button's data attribute.
 * @return {boolean} True if the value is a positive integer.
 */
const isPageNumber = ( value ) => /^[0-9]+$/.test( value );

const intersectionObserver = new window.IntersectionObserver(
	( entries ) => {
		entries.forEach( ( entry ) => {
			// load posts
			if ( entry.isIntersecting ) {
				fetchPosts( entry.target );
			}
		} );
	},
	{
		threshold: 0.5,
		// The infinite scroll trigger has no size. When it is the last thing
		// on the page it can sit a fraction of a pixel below the lowest point
		// the page scrolls to, so it has to count as reached before it is
		// inside the viewport.
		rootMargin: '100px',
	}
);

/**
 * Load page from server, extract and append new posts to button's query block.
 *
 * @param {*} target
 */
const fetchPosts = ( target ) => {
	const button = target?.closest( '.wp-load-more__button' );

	if ( ! button ) {
		return;
	}
	const container = button.closest( '.wp-block-query' );

	// return early if button is still loading or required data not found
	if (
		button.classList.contains( 'loading' ) ||
		! container ||
		! button.dataset.queryUrl ||
		! button.dataset.queryNextPage
	) {
		return;
	}

	// The parameter name and value come from the button's data attributes, which
	// a post author can set to anything. Only ever let them drive the plugin's
	// own numeric pagination parameter, so the request stays a normal page
	// request to this URL and can't be pointed at another endpoint. This guard
	// also covers the data-update-url history/href rebuild further down, which
	// is only reached once the button has passed it.
	if (
		! isAllowedPageParam( button.dataset.queryUrl ) ||
		! isPageNumber( button.dataset.queryNextPage )
	) {
		return;
	}

	const fetchUrl = getUrlWithParam(
		button.dataset.queryUrl,
		button.dataset.queryNextPage
	);

	//set loading text and classes
	button.classList.add( 'loading' );

	//dispatch event
	document.dispatchEvent( qllmLoadStart );

	let loaded = false;

	// Load posts via fetch from the button URL.
	fetch( fetchUrl, {
		method: 'GET',
		headers: {
			'Content-Type': 'text/html',
		},
	} )
		.then( function ( response ) {
			if ( ! response.ok ) {
				throw new Error( 'Network response was not ok.' );
			}

			// The response must be the HTML page we paginated, not JSON or
			// anything else a redirected request could return.
			const contentType = response.headers.get( 'Content-Type' ) || '';
			if ( ! contentType.includes( 'text/html' ) ) {
				throw new Error( 'Unexpected response content type.' );
			}

			return response.text();
		} )
		.then( function ( data ) {
			loaded = true;

			// Parse the fetched page in an inert document. Unlike assigning to
			// innerHTML of a live element, DOMParser does not load resources or
			// run markup, so nothing in the response executes while we look for
			// the posts to append.
			const parsed = new window.DOMParser().parseFromString(
				data,
				'text/html'
			);

			// get region from container
			const containerRegion = container.dataset.qllmQueryRegion || '';

			// find container in fetched HTML matching container's region
			const posts = parsed.querySelector(
				`.wp-block-query[data-qllm-query-region="${ window.CSS.escape(
					containerRegion
				) }"] .wp-block-post-template`
			);

			// Append only the post nodes from the matching template, importing
			// them into the live document one by one.
			const targetTpl = container.querySelector(
				'.wp-block-post-template'
			);
			if ( targetTpl && posts ) {
				Array.from( posts.children ).forEach( ( post ) => {
					targetTpl.appendChild( document.importNode( post, true ) );
				} );
			}

			const buttonElement = button.closest( '.wp-block-button' );

			if ( buttonElement ) {
				buttonElement.classList.remove( 'loading' );
			}

			const queryNextPage = +button.dataset.queryNextPage;
			const queryMaxPage = +button.dataset.queryMaxPage;

			//update URL
			if ( button.dataset.updateUrl ) {
				const newUrl = getUrlWithParam(
					button.dataset.queryUrl,
					queryNextPage
				);

				window.history.pushState( {}, '', newUrl );
			}

			//no more posts available -> remove button
			if ( queryNextPage >= queryMaxPage ) {
				if (
					button.classList.contains( 'wp-load-more__infinite-scroll' )
				) {
					intersectionObserver.unobserve( button );
				}

				// A "no more posts" text after the button shows once the
				// button is gone, so only the button is removed then.
				if (
					button.parentElement?.querySelector(
						'.wp-load-more__no-more-posts'
					)
				) {
					button.remove();
				} else {
					button.closest( '.wp-block-buttons' )?.remove();
				}

				return;
			}

			//update button attributes
			if ( queryNextPage < queryMaxPage ) {
				button.dataset.queryNextPage = queryNextPage + 1;

				const url = getUrlWithParam(
					button.dataset.queryUrl,
					button.dataset.queryNextPage
				);

				button.href = url.toString();
			}
		} )
		.catch( ( error ) => {
			//eslint-disable-next-line no-console
			console.error( 'Fetch error:', error );
		} )
		//cleanup
		.finally( () => {
			//reset loading text and classes
			button.classList.remove( 'loading' );

			//dispatch event
			document.dispatchEvent( qllmLoadEnd );

			// The observer only calls back when the trigger enters or leaves
			// its range. If the new posts did not push the trigger out of
			// range, nothing would load the next page, so observe it again:
			// that always calls back once with where the trigger is now.
			// Not after a failed request, which would be retried straight
			// away for as long as it keeps failing.
			if (
				loaded &&
				button.isConnected &&
				button.classList.contains( 'wp-load-more__infinite-scroll' )
			) {
				intersectionObserver.unobserve( button );
				intersectionObserver.observe( button );
			}
		} );
};

/**
 * Setup buttons and add listeners when ready
 */
domReady( () => {
	'use strict';

	// load more buttons
	// add listeners
	document.addEventListener( 'click', function ( e ) {
		const btn = e.target.closest(
			'.wp-load-more__button:not(.wp-load-more__infinite-scroll)'
		);
		if ( ! btn ) {
			return;
		}
		e.preventDefault();
		fetchPosts( btn );
	} );

	// infinite scroll
	// add listeners
	document
		.querySelectorAll( '.wp-load-more__infinite-scroll' )
		.forEach( function ( button ) {
			intersectionObserver.observe( button );
		} );
} );
