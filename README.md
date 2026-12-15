# HSMA-7 Module 2G: Creating a DES interface with Streamlit - Part 1

## Information for students

### Link to materials

**You can view the slides and apps for this module at: https://hsma-programme.github.io/hsma7_2g_streamlit_part1**

### GitHub codespaces

If you are having trouble completing the exercises on your own machine, you can work on them via GitHub codespaces in the browser.

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://github.com/codespaces/new?hide_repo_select=true&repo=1445863043&skip_quickstart=true&ref=main)

When you open codespaces, it should have installed Python 3.14 and the packages required for the HSMA `des` environment. You can confirm this has set-up correctly by running `python --version` and `pip list` from terminal and checking the list of installed packages.

**Viewing the streamlit app:** When running a streamlit app, you will see a message similar to:

```
  You can now view your Streamlit app in your browser.

  Local URL: http://localhost:8501
  Network URL: http://10.0.3.74:8501
  External URL: http://172.166.151.121:8501
```

However, on codespaces, you need to use the forwarded port. This should appear in a pop-up, but if not, click on the "Ports" tab. There, you should see a port and a forwarded addresses. Open the forwarded address to view your app.

![](slides/template/banner_hq.png)

<br>

## Information for maintainers

### About this repository

Simple examples (e.g., individual widgets) are shared as screenshots, or run directly within the slides using stlite if it is anticipated the teacher will interact with the app. This is to avoid the memory use of running multiple Pyodide sessions within the slides.

For this same reason, larger apps are deployed separately, using two methods: **stlite** and **Streamlit Community Cloud**.

GitHub Pages hosts the landing page, slides and stlite apps from this repository. The root `index.qmd` and `_quarto.yml` define the site, with the landing page linking to the slides and apps. Each app directory includes its own copy of the simulation model (`model.py`) and an `index.html` file for running the app with stlite.

**Key files and folders:**

| Path | Contents |
| - | - |
| `app/singlepage/` | A simple, single-page app that runs the simulation and displays results. |
| `app/multipage/` | A multipage version with a home page, demonstrating `st.navigation()`. |
| `exercises/` | Exercise materials (solutions stored separately in Dropbox prior to module delivery).
| `slides/slides.qmd` | Main Quarto slides file. |
| `slides/code/` | Python examples, kept separate to make the slides easier to read and search. |
| `template/` | Templates and assets for the HSMA slide style. |
| `index.qmd` | Landing page linking to the slides and apps. |
| `_quarto.yml` | Quarto site configuration |

<br>

### Viewing the slides locally and apps locally via stlite

The slides environment is defined in `slides/environment.yml`. It is similar to the HSMA `des` environment, but with a few extra dependencies required for rendering the slides. A `requirements.txt` is also provided for use by GitHub actions.

```
mamba env create --file slides/environment.yml
mamba activate hsma7_streamlit_slides
```

Then run:

```
quarto render
quarto preview
```

<br>

### Running the apps locally with streamlit

Activate the HSMA `des` GitHub environment. The environment file required is available in <https://github.com/hsma-chief-elf/H7_Phase_1_Artefacts>: `DES_2/environment/environment.yml`.

> **Note:** A record of the packages needed is also available in this repository under `app/.../requirements.txt` as it is required for deployment.

```
mamba activate des
```

To view the single page app:

```
streamlit run app/singlepage/app.py
```

To view the multipage app:

```
streamlit run app/multipage/app.py
```

<br>

### Solutions

Solutions for the exercises are on Dropbox (`Planet_HSMA/HSMA_7/solutions/2G_streamlit_solutions`). After the session, these should be uploaded to this GitHub repository.
